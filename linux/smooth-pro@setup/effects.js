'use strict';
// What makes the bar feel alive: icons that grow under the pointer and hop, light spreading from a
// click, a soft orb for pill morphs, and the wave that brings islands over the screen edge.
// Numbers from upstream smooth-pro `compose` (MIT/Apache); code our own.

const Cairo = imports.cairo;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const M = require('./motion');
const { roundRect } = require('./glass');

const { Motion, Ease, cubicBezier } = M;
const RISE = cubicBezier(0.2, 0.75, 0.45, 1);
const FALL = cubicBezier(0.55, 0, 0.8, 0.25);

const _live = new Set();     // effect actors that are still on screen
const _sources = new Set();  // GLib sources (hop repeat)

M.addCancelHook(() => {
    for (const id of _sources)
        GLib.source_remove(id);
    _sources.clear();
    for (const a of [..._live]) {
        try {
            a.destroy();
        } catch (e) {
            // gone
        }
    }
    _live.clear();
});

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

// ── Lens: icons near the pointer grow, up to `max` times, from their bottom centre ──
class Lens {
    constructor() {
        this._items = new Map(); // actor -> {reach, m, destroyId}
        this._x = -1e9;
        this._s = { k: 0 };
    }

    attach(actor, { reach = 92, max = 1.4 } = {}) {
        if (this._items.has(actor))
            this.detach(actor);
        actor.set_pivot_point(0.5, 1);
        const destroyId = actor.connect('destroy', () => this._items.delete(actor));
        this._items.set(actor, { reach, m: max - 1, destroyId });
        this._apply(actor);
    }

    detach(actor) {
        const it = this._items.get(actor);
        if (!it)
            return;
        this._items.delete(actor);
        try {
            actor.disconnect(it.destroyId);
            actor.set_scale(1, 1);
        } catch (e) {
            // destroyed
        }
    }

    follow(stageX) {
        this._x = stageX;
        this._applyAll();
    }

    // 1 while the pointer is over the bar, 0 otherwise; reached in Motion.popover ms.
    strength(k) {
        M.keyframes(this._s, 'k', [[1, k, Ease.outQuad]], Motion.popover, {
            onUpdate: () => this._applyAll(),
            onDone: () => this._applyAll(),
        });
        if (Motion.reduced || !Motion.popover)
            this._applyAll();
    }

    // Scale for an icon centred at `cx` (stage x).
    scaleAt(cx, reach = 92, max = 1.4) {
        const n = Math.max(0, 1 - Math.abs(cx - this._x) / reach);
        return 1 + this._s.k * (max - 1) * n * n * (3 - 2 * n);
    }

    _apply(actor) {
        const it = this._items.get(actor);
        if (!it)
            return;
        let cx;
        const parent = actor.get_parent();
        if (parent) {
            const [px] = parent.get_transformed_position();
            cx = px + actor.x + actor.width / 2;
        } else {
            cx = actor.x + actor.width / 2;
        }
        const n = Math.max(0, 1 - Math.abs(cx - this._x) / it.reach);
        const s = 1 + this._s.k * it.m * n * n * (3 - 2 * n);
        actor.set_scale(s, s);
    }

    _applyAll() {
        for (const a of this._items.keys())
            this._apply(a);
    }

    destroy() {
        M.cancel(this._s);
        for (const a of [...this._items.keys()])
            this.detach(a);
        this._items.clear();
    }
}

// ── hop: leave the ground and land again, squashed a little both times (520 ms) ──
function hop(actor, up = 10) {
    const ms = Motion.hop;
    if (!ms || !actor)
        return 0;
    actor.set_pivot_point(0.5, 1);
    M.keyframes(actor, 'translation_y',
        [[0.08, 0, FALL], [0.36, -up, RISE], [0.64, 0, FALL], [0.80, -up * 0.16, RISE], [1, 0, FALL]], ms);
    M.keyframes(actor, 'scale_x',
        [[0.08, 1.08, FALL], [0.24, 0.95, RISE], [0.60, 0.98, FALL], [0.70, 1.10, RISE], [1, 1, RISE]], ms);
    M.keyframes(actor, 'scale_y',
        [[0.08, 0.88, FALL], [0.24, 1.07, RISE], [0.60, 1.02, FALL], [0.70, 0.88, RISE], [1, 1, RISE]], ms);
    return ms;
}

// Hop every 1.1 s until stop() is called (the app's window appeared) or 6 s passed.
function hopRepeat(actor, up = 10, { every = 1100, max = 6000 } = {}) {
    let id = 0;
    const started = GLib.get_monotonic_time();
    const stop = () => {
        if (id) {
            GLib.source_remove(id);
            _sources.delete(id);
            id = 0;
        }
    };
    if (!hop(actor, up))
        return stop;
    id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, every, () => {
        if ((GLib.get_monotonic_time() - started) / 1000 + Motion.hop > max || !actor.get_stage()) {
            _sources.delete(id);
            id = 0;
            return GLib.SOURCE_REMOVE;
        }
        hop(actor, up);
        return GLib.SOURCE_CONTINUE;
    });
    _sources.add(id);
    const did = actor.connect('destroy', stop);
    return () => {
        stop();
        try {
            actor.disconnect(did);
        } catch (e) {
            // gone
        }
    };
}

function _pivotForPress(actor) {
    const p = actor.pivot_point;
    if (p && p.x === 0 && p.y === 0)
        actor.set_pivot_point(0.5, 0.5);
}

function press(actor) {
    _pivotForPress(actor);
    M.springTo(actor, 'scale_x', 0.9, Motion.feedback);
    M.springTo(actor, 'scale_y', 0.9, Motion.feedback);
}

function release(actor) {
    _pivotForPress(actor);
    M.springTo(actor, 'scale_x', 1, Motion.bounce);
    M.springTo(actor, 'scale_y', 1, Motion.bounce);
}

// Where an effect drawn over `host` goes: inside it when its layout lets children float, else on
// top of the whole UI at the same place. Returns {parent, x, y, w, h, ox, oy} (ox/oy = stage origin).
function _safeDestroy(actor) {
    if (!actor)
        return;
    try {
        actor.hide();
        const p = actor.get_parent ? actor.get_parent() : null;
        if (p)
            p.remove_child(actor);
    } catch (_e) {
        // Already detached.
    }
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        try {
            actor.destroy();
        } catch (_e) {
            // Already destroyed.
        }
        return GLib.SOURCE_REMOVE;
    });
}

function _place(host) {
    if (!host || !host.get_stage())
        return null;
    const [hx, hy] = host.get_transformed_position();
    const [w, h] = host.get_transformed_size();
    return { parent: imports.ui.main.uiGroup, x: hx, y: hy, w, h, ox: hx, oy: hy, k: 1 };
}

function _alphaOf(color, dflt) {
    return color && color.a !== undefined && color.a < 1 ? color.a : dflt;
}

function _lightStops(grad, c, a) {
    for (const [at, k] of [[0, 1], [0.35, 0.62], [0.7, 0.18], [1, 0]])
        grad.addColorStopRGBA(at, c.r, c.g, c.b, a * k);
}

// Light that spreads from a click inside the host's rounded shape (420 ms) and is thrown away.
// `color`: palette colour; its alpha is used if < 1, else 0.35.
function bloom(hostActor, stageX, stageY, color, radius = 0) {
    const ms = Motion.bloom;
    if (!ms || !hostActor || !hostActor.get_stage())
        return 0;
    const pl = _place(hostActor);
    if (!pl || pl.w < 1 || pl.h < 1)
        return 0;
    const c = color || { r: 0.55, g: 0.48, b: 1 };
    const alpha = _alphaOf(color, 0.35);
    const k = pl.k || 1;
    const lx = (stageX - pl.ox) / k, ly = (stageY - pl.oy) / k;
    const w = pl.w, h = pl.h;
    const reach = Math.hypot(Math.max(lx, w - lx), Math.max(ly, h - ly)) * 1.35;
    const q = Math.min(radius, w / 2, h / 2);
    const area = new St.DrawingArea({ reactive: false, x: pl.x, y: pl.y, width: Math.ceil(w), height: Math.ceil(h) });
    const st = { t: 0 };
    area.connect('repaint', a => {
        const cr = a.get_context();
        try {
            const t = st.t;
            const scale = 0.12 + 0.88 * Ease.soft(t);
            // brightness over time
            const keys = [[0, 0.7], [0.15, 1], [0.4, 0.75], [1, 0]];
            let o = 0;
            for (let i = 1; i < keys.length; i++) {
                if (t <= keys[i][0]) {
                    const [t0, v0] = keys[i - 1], [t1, v1] = keys[i];
                    o = v0 + (v1 - v0) * (t - t0) / (t1 - t0);
                    break;
                }
            }
            roundRect(cr, 0, 0, w, h, q);
            cr.clip();
            const R = Math.max(1, reach * scale);
            const g = new Cairo.RadialGradient(lx, ly, 0, lx, ly, R);
            _lightStops(g, c, alpha * o);
            cr.setSource(g);
            cr.paint();
        } finally {
            cr.$dispose();
        }
    });
    area.connect('destroy', () => {
        M.cancel(st);
        _live.delete(area);
    });
    pl.parent.add_child(area);
    _live.add(area);
    M.keyframes(st, 't', [[1, 1, Ease.linear]], ms, {
        onUpdate: () => area.queue_repaint(),
        onDone: () => _safeDestroy(area),
    });
    return ms;
}

// A soft round glow at the host's centre, 1.4× its height, blooming and fading (pill morphs).
function orb(hostActor, color, ms = 640) {
    if (Motion.reduced || !hostActor || !hostActor.get_stage())
        return 0;
    const pl = _place(hostActor);
    if (!pl)
        return 0;
    const c = color || { r: 0.55, g: 0.48, b: 1 };
    const alpha = _alphaOf(color, 1);
    const core = { r: c.r + (1 - c.r) * 0.45, g: c.g + (1 - c.g) * 0.45, b: c.b + (1 - c.b) * 0.45 };
    const D = Math.max(8, Math.round(pl.h * 1.4));
    const area = new St.DrawingArea({
        reactive: false, width: D, height: D,
        x: Math.round(pl.x + (pl.w - D) / 2), y: Math.round(pl.y + (pl.h - D) / 2),
    });
    area.set_pivot_point(0.5, 0.5);
    area.connect('repaint', a => {
        const cr = a.get_context();
        try {
            // a whiter core inside the accent light, like the upstream banner
            const g = new Cairo.RadialGradient(D / 2, D / 2, 0, D / 2, D / 2, D / 2);
            g.addColorStopRGBA(0, core.r, core.g, core.b, alpha);
            g.addColorStopRGBA(0.3, c.r, c.g, c.b, alpha * 0.8);
            g.addColorStopRGBA(0.65, c.r, c.g, c.b, alpha * 0.28);
            g.addColorStopRGBA(1, c.r, c.g, c.b, 0);
            cr.setSource(g);
            cr.paint();
        } finally {
            cr.$dispose();
        }
    });
    area.connect('destroy', () => _live.delete(area));
    pl.parent.add_child(area);
    _live.add(area);
    area.opacity = 0;
    area.set_scale(0.35, 0.35);
    M.keyframes(area, 'scale_x', [[1, 1, Ease.soft]], ms);
    M.keyframes(area, 'scale_y', [[1, 1, Ease.soft]], ms);
    M.keyframes(area, 'opacity', [[0.16, 255, Ease.linear], [1, 0, Ease.linear]], ms, {
        onDone: () => _safeDestroy(area),
    });
    return ms;
}

// Islands coming over the screen edge (enter) or going back (leave), as a wave from the pointer.
// items: [{actor, rect:{x,y,w,h}}] (rect = resting place, stage coords). Returns total ms.
function emergeWave(items, pointerX, dy, enter) {
    if (!items || !items.length)
        return 0;
    const px = pointerX;
    const fars = items.map(({ rect: r }) => Math.max(0, r.x - px, px - (r.x + r.w)));
    const first = Math.min(...fars), last = Math.max(...fars);
    let total = 0;
    items.forEach((it, i) => {
        const a = it.actor, r = it.rect, far = fars[i];
        if (!a)
            return;
        const near = Math.max(0, 1 - far / 600);
        const pull = clamp((px - (r.x + r.w / 2)) * 0.24, -150, 150);
        a.set_pivot_point(0.5, 1);
        if (enter) {
            const sp = Motion.emerge(near);
            // Called back halfway: it just turns around from where it is.
            const turning = a.opacity > 0 && M.isAnimating(a, 'translation_y');
            const delay = turning ? 0 : Motion.wave(far - first);
            const s0 = 0.66 - 0.36 * near;
            const from = turning ? undefined : { translation_x: pull, translation_y: dy, scale_x: s0, scale_y: s0 };
            if (!turning && !Motion.reduced) {
                a.opacity = 0;
                a.translation_x = pull;
                a.translation_y = dy;
                a.set_scale(s0, s0);
            }
            M.springProps(a, { translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1 }, sp, { delay, from });
            M.fadeTo(a, 255, Motion.contentOut, { delay });
            total = Math.max(total, Motion.reduced ? 0 : delay + sp.settle() * 1000);
        } else {
            const delay = Motion.wave((last - far) * 0.4);
            M.springProps(a, { translation_x: pull * 0.6, translation_y: dy, scale_x: 0.72, scale_y: 0.72 },
                Motion.sink, { delay });
            M.fadeTo(a, 0, Motion.popover, { delay });
            total = Math.max(total, Motion.reduced ? 0 : delay + Math.max(Motion.sink.settle() * 1000, Motion.popover));
        }
    });
    return Math.round(total);
}

module.exports = { Lens, hop, hopRepeat, press, release, bloom, orb, emergeWave };
