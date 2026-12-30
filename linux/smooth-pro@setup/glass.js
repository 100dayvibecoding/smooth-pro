'use strict';
// A piece of glass: shadow, wallpaper backdrop, tint, rim and content, all following one shape of
// five numbers {x, y, w, h, r}. Springs run on those numbers; every layer is drawn from them, so
// no part can lag behind another (upstream "Glass"; numbers from upstream, code our own).
//
// St in Cinnamon 6.6 has no background-size/-position, so shadow + backdrop + tint + rim are painted
// with Cairo into one St.DrawingArea from a cached surface of the blurred wallpaper, clipped to the
// rounded shape. Content is a normal St.Widget above it.

const Cairo = imports.cairo;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const M = require('./motion');
const P = require('./palette');

// ── shared wallpaper surfaces ──
const _surfaces = new Map(); // path -> {surface, w, h, refs}

function _acquire(path) {
    if (!path)
        return null;
    let s = _surfaces.get(path);
    if (!s) {
        let surface;
        try {
            surface = Cairo.ImageSurface.createFromPNG(path);
        } catch (e) {
            return null;
        }
        const w = surface.getWidth(), h = surface.getHeight();
        if (!w || !h)
            return null;
        s = { surface, w, h, refs: 0, path };
        _surfaces.set(path, s);
    }
    s.refs++;
    return s;
}

function _release(s) {
    if (!s)
        return;
    s.refs--;
    if (s.refs <= 0) {
        _surfaces.delete(s.path);
        try {
            s.surface.finish();
        } catch (e) {
            // ignore
        }
    }
}

function scaleFactor() {
    try {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
    } catch (e) {
        return 1;
    }
}

function roundRect(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    if (r <= 0.01) {
        cr.rectangle(x, y, w, h);
        return;
    }
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function setRGBA(cr, c, mul = 1) {
    cr.setSourceRGBA(c.r, c.g, c.b, c.a * mul);
}

// Upstream shadow profile at signed distance d from the (offset) shape: a wide soft fall-off plus
// a tight contact shadow.
function shadowAlpha(d, reach) {
    const cl = v => Math.max(0, Math.min(1, v));
    const soft = Math.pow(1 - cl(d / reach + 0.12), 3) * 0.62;
    const tight = Math.pow(1 - cl(d / (reach * 0.22)), 2) * 0.30;
    return soft + tight;
}

const STYLE = {
    // reach ~ CSS blur, offset ~ CSS y, alpha ~ CSS shadow alpha (spec §3)
    island: { reach: 14, offset: 4, alpha: 0.35 },
    panel: { reach: 26, offset: 8, alpha: 0.45 },
};

class Glass {
    constructor({ name, kind = 'island', palette, backdrop, reactive = true } = {}) {
        this.kind = kind === 'panel' ? 'panel' : 'island';
        this._pal = palette || P.makePalette(true, null);
        this._k = scaleFactor();
        const st = STYLE[this.kind];
        this._reach = st.reach * this._k;
        this._offset = st.offset * this._k;
        this._margin = Math.ceil(this._reach + this._offset + 2);
        this._shape = { x: 0, y: 0, w: 0, h: 0, r: 0 };
        this._target = { ...this._shape };
        this._hover = { v: 0 };
        this._geo = null;
        this._surf = null;
        this._info = null;

        this.actor = new St.Widget({ name: name || 'smooth-pro-glass', reactive, x: 0, y: 0 });
        this.actor._smoothGlass = this;
        this._body = new St.Widget({ x: 0, y: 0 });
        this._paint = new St.DrawingArea({ reactive: false });
        this._paintId = this._paint.connect('repaint', area => this._draw(area));
        this.content = new St.Widget({ layout_manager: new Clutter.BinLayout(), x: 0, y: 0 });
        this._body.add_child(this._paint);
        this._body.add_child(this.content);
        this.actor.add_child(this._body);
        this._destroyId = this.actor.connect('destroy', () => this._teardown());

        this.setBackdrop(backdrop || null);
    }

    get shape() {
        return { ...this._shape };
    }

    get target() {
        return { ...this._target };
    }

    // Head for a shape; spring null = at once. r defaults to h/2 (island) / 24 (panel).
    setShape(shape, spring = null, opts = {}) {
        if (!this.actor)
            return;
        const r = shape.r !== undefined && shape.r !== null
            ? shape.r : this.kind === 'panel' ? 24 * this._k : shape.h / 2;
        const t = { x: shape.x, y: shape.y, w: Math.max(0, shape.w), h: Math.max(0, shape.h), r };
        this._target = t;
        // A glass that was never placed appears where it is told.
        const first = this._geo === null;
        M.springProps(this._shape, t, first ? null : spring, {
            onUpdate: () => this._layout(),
            onDone: opts.onDone,
            delay: opts.delay,
        });
    }

    setPalette(palette) {
        this._pal = palette || this._pal;
        if (this._paint)
            this._paint.queue_repaint();
    }

    setBackdrop(info) {
        const path = info ? info.thumb || info.path : null;
        const old = this._surf;
        this._info = info || null;
        this._surf = path ? _acquire(path) : null;
        _release(old);
        if (this._paint)
            this._paint.queue_repaint();
    }

    setHover(on) {
        if (!this.actor)
            return;
        const lift = 1.5 * this._k;
        M.springTo(this._hover, 'v', on ? 1 : 0, M.Motion.feedback, {
            onUpdate: v => {
                if (!this._body)
                    return;
                this._body.translation_y = -lift * v;
                this._paint.queue_repaint();
            },
        });
    }

    _layout() {
        if (!this.actor)
            return;
        const s = this._shape;
        const x = Math.round(s.x), y = Math.round(s.y);
        const w = Math.max(1, Math.round(s.w)), h = Math.max(1, Math.round(s.h));
        const g = this._geo;
        const m = this._margin;
        if (!g || g.x !== x || g.y !== y)
            this.actor.set_position(x, y);
        if (!g || g.w !== w || g.h !== h) {
            this.actor.set_size(w, h);
            this._body.set_size(w, h);
            this.content.set_size(w, h);
            this._paint.set_position(-m, -m);
            this._paint.set_size(w + 2 * m, h + 2 * m);
        }
        this._geo = { x, y, w, h, r: s.r };
        this._paint.queue_repaint();
    }

    _draw(area) {
        const cr = area.get_context();
        try {
            this._paintGlass(cr, area);
        } catch (e) {
            global.logError('smooth-pro glass: ' + e + '\n' + e.stack);
        } finally {
            cr.$dispose();
        }
    }

    _paintGlass(cr, area) {
        const g = this._geo;
        if (!g)
            return;
        const m = this._margin, w = g.w, h = g.h;
        const [aw, ah] = area.get_surface_size();
        const r = Math.max(0, Math.min(g.r, h / 2, w / 2));
        const p = this._pal;
        const st = STYLE[this.kind];
        const dark = p.dark !== false;

        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);

        // 1. shadow, outside the body only (so nothing dark shows through while fading)
        const reach = this._reach, off = this._offset;
        const strength = (st.alpha / 0.72) * (dark ? 1 : 0.5);
        cr.save();
        cr.setFillRule(Cairo.FillRule.EVEN_ODD);
        cr.rectangle(0, 0, aw, ah);
        roundRect(cr, m, m, w, h, r);
        cr.clip();
        const steps = Math.ceil(reach + off);
        for (let i = 0; i < steps; i++) {
            const d0 = -off + i, d1 = d0 + 1;
            const a = shadowAlpha(d0 + 0.5, reach) * strength;
            if (a < 0.004)
                continue;
            roundRect(cr, m - d1, m + off - d1, w + 2 * d1, h + 2 * d1, r + d1);
            roundRect(cr, m - d0, m + off - d0, w + 2 * d0, h + 2 * d0, Math.max(0, r + d0));
            cr.setSourceRGBA(0, 0, 0, Math.min(1, a));
            cr.fill();
        }
        cr.restore();

        // 2. backdrop + 3. tint (+ hover glow)
        cr.save();
        roundRect(cr, m, m, w, h, r);
        cr.clip();
        const info = this._info;
        if (this._surf && info && info.monitor) {
            const mon = info.monitor;
            let px = 0, py = 0;
            const parent = this.actor.get_parent();
            if (parent) {
                const [tx, ty] = parent.get_transformed_position();
                if (Number.isFinite(tx) && Number.isFinite(ty)) {
                    // transformed position includes the parent's own translations; use its
                    // untransformed origin chain instead when it is a plain container at rest
                    px = tx - (parent.translation_x || 0);
                    py = ty - (parent.translation_y || 0);
                }
            }
            // Translations (emerge wave, hover lift) carry the backdrop along: they are brief, and
            // repainting for them would cost a frame each.
            const gx = px + g.x;
            const gy = py + g.y;
            cr.save();
            cr.translate(m + mon.x - gx, m + mon.y - gy);
            cr.scale(mon.width / this._surf.w, mon.height / this._surf.h);
            cr.setSourceSurface(this._surf.surface, 0, 0);
            const pat = cr.getSource();
            pat.setFilter(Cairo.Filter.GOOD);
            pat.setExtend(Cairo.Extend.PAD);
            cr.paint();
            cr.restore();
            const grad = new Cairo.LinearGradient(0, m, 0, m + h);
            grad.addColorStopRGBA(0, p.tintTop.r, p.tintTop.g, p.tintTop.b, p.tintTop.a);
            grad.addColorStopRGBA(1, p.tintBottom.r, p.tintBottom.g, p.tintBottom.b, p.tintBottom.a);
            cr.setSource(grad);
            cr.paint();
        } else {
            setRGBA(cr, p.solid);
            cr.paint();
        }
        const hv = this._hover.v;
        if (hv > 0.002) {
            setRGBA(cr, p.glow, Math.min(1, hv));
            cr.paint();
        }
        cr.restore();

        // 4. rim: 1px, strong at the top, fading towards the bottom; plus a top inner highlight
        if (p.rim.a > 0) {
            roundRect(cr, m + 0.5, m + 0.5, w - 1, h - 1, Math.max(0, r - 0.5));
            const rim = new Cairo.LinearGradient(0, m, 0, m + h);
            rim.addColorStopRGBA(0, p.rim.r, p.rim.g, p.rim.b, p.rim.a);
            rim.addColorStopRGBA(1, p.rim.r, p.rim.g, p.rim.b, p.rim.a * 0.3);
            cr.setSource(rim);
            cr.setLineWidth(1);
            cr.stroke();
        }
        const hl = p.highlight || (dark ? { r: 1, g: 1, b: 1, a: 0.10 } : { r: 1, g: 1, b: 1, a: 0.6 });
        if (w > 4 && h > 4) {
            roundRect(cr, m + 1.5, m + 1.5, w - 3, h - 3, Math.max(0, r - 1.5));
            const top = new Cairo.LinearGradient(0, m + 1, 0, m + 1 + Math.min(h * 0.5, 14));
            top.addColorStopRGBA(0, hl.r, hl.g, hl.b, hl.a);
            top.addColorStopRGBA(1, hl.r, hl.g, hl.b, 0);
            cr.setSource(top);
            cr.setLineWidth(1);
            cr.stroke();
        }
    }

    _teardown() {
        M.cancel(this._shape);
        M.cancel(this._hover);
        _release(this._surf);
        this._surf = null;
        if (this._paint && this._paintId)
            this._paint.disconnect(this._paintId);
        this._paintId = 0;
        this._paint = null;
        this._body = null;
        this.content = null;
        if (this.actor)
            this.actor._smoothGlass = null;
        this.actor = null;
    }

    destroy() {
        if (!this.actor)
            return;
        const a = this.actor;
        if (this._destroyId)
            a.disconnect(this._destroyId);
        this._destroyId = 0;
        this._teardown();
        try {
            const p = a.get_parent ? a.get_parent() : null;
            if (p)
                p.remove_child(a);
        } catch (_e) {
            // Already detached.
        }
        a.destroy();
    }
}

module.exports = { Glass, roundRect, shadowAlpha, scaleFactor };
