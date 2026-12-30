'use strict';
// Small widget kit for the panels: every style is inline and comes from the palette,
// so accent/tint follow the wallpaper. Sizes in CSS are logical px (St scales them).

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Pango = imports.gi.Pango;
const Cairo = imports.cairo;
const Pal = require('./palette');
const Effects = require('./effects');
const M = require('./motion');
const Glyphs = require('./glyphs');

const FONT = 'Inter, sans-serif';

function rgb01(c, alpha) {
    const k = c.r > 1 || c.g > 1 || c.b > 1 ? 255 : 1;
    return [c.r / k, c.g / k, c.b / k, alpha !== undefined ? alpha : c.a !== undefined ? c.a : 1];
}

function spawn(argv) {
    try {
        const [, args] = typeof argv === 'string' ? GLib.shell_parse_argv(argv) : [true, argv];
        GLib.spawn_async(null, args, null, GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD, null);
        return true;
    } catch (e) {
        global.logError(`smooth-pro: spawn failed ${argv}: ${e.message}`);
        return false;
    }
}

// A click handler may rebuild the list its own button lives in; never do that while St is still
// inside the button's signal (it aborts the desktop). Everything pending is dropped with the host.
const _pending = new Set();
function defer(fn) {
    const id = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        _pending.delete(id);
        try {
            fn();
        } catch (e) {
            global.logError(e);
        }
        return GLib.SOURCE_REMOVE;
    });
    _pending.add(id);
}

// A button inside another one (the › of a tile, the × of a row): the same event reaches both, and
// only the inner one may act on it.
const _last = { press: null, click: null };
function takenByChild(kind, btn, time) {
    const l = _last[kind];
    if (l && l.time === time && l.btn !== btn && btn.contains(l.btn)) {
        return true;
    }
    _last[kind] = { btn, time };
    return false;
}

function dropDeferred() {
    _last.press = null;
    _last.click = null;
    for (const id of _pending) {
        GLib.Source.remove(id);
    }
    _pending.clear();
}

function have(prog) {
    return !!GLib.find_program_in_path(prog);
}

// First available command of a list ([argv|string]); null if none.
function firstCmd(list) {
    for (const c of list) {
        const prog = (typeof c === 'string' ? c.split(' ')[0] : c[0]);
        if (have(prog)) {
            return c;
        }
    }
    return null;
}

class Kit {
    constructor(pal, scale) {
        this.pal = pal;
        this.S = scale || 1;
        this.dark = !!pal.dark;
    }

    c(key, a) {
        const v = this.pal[key];
        return Pal.css(v, a);
    }

    font(size, weight = 400, color = 'text', alpha) {
        const col = typeof color === 'string' && this.pal[color] ? this.c(color, alpha) : color;
        return `font-family: ${FONT}; font-size: ${size}px; font-weight: ${weight}; color: ${col};`;
    }

    label(text, { size = 13, weight = 400, color = 'text', alpha, style = '', expand = false, xAlign, yAlign = Clutter.ActorAlign.CENTER, ellipsize = true, name, width } = {}) {
        const l = new St.Label({
            text: String(text ?? ''),
            style: this.font(size, weight, color, alpha) + (width ? `width: ${width}px;` : '') + style,
            x_expand: expand,
            y_align: yAlign,
        });
        // Clutter keeps the old width when the text changes before the first allocation.
        l.clutter_text.connect('text-changed', c => c.queue_relayout());
        if (name) {
            l.name = name;
        }
        if (xAlign !== undefined) {
            l.x_align = xAlign;
        }
        if (ellipsize) {
            l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        } else {
            l.clutter_text.line_wrap = true;
        }
        if (xAlign === Clutter.ActorAlign.END) {
            l.clutter_text.x_align = Clutter.ActorAlign.END;
        }
        return l;
    }

    icon(name, size = 15, color = 'dim', { gicon = null, style = '', alpha } = {}) {
        const col = this.pal[color] ? this.c(color, alpha) : color;
        const i = new St.Icon({
            icon_size: size,
            style: `color: ${col};` + style,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (gicon) {
            i.gicon = gicon;
        } else {
            i.icon_name = name;
        }
        return i;
    }

    box({ vertical = false, spacing = 0, style = '', expand = false, yExpand = false, xAlign, yAlign, name, reactive = false } = {}) {
        const b = new St.BoxLayout({
            vertical,
            style: `spacing: ${spacing}px;` + style,
            x_expand: expand,
            y_expand: yExpand,
            reactive,
        });
        if (xAlign !== undefined) {
            b.x_align = xAlign;
        }
        if (yAlign !== undefined) {
            b.y_align = yAlign;
        }
        if (name) {
            b.name = name;
        }
        return b;
    }

    // Holds one child in its middle. xAlign / yAlign place the bin itself inside its parent.
    // St.Bin's own x-align is an St.Align (Clutter's CENTER is its END), hence the explicit setters.
    bin(child, { style = '', xAlign, yAlign, expand = false, name, fill = false } = {}) {
        const b = new St.Bin({
            style: style || null, x_expand: expand, child: child || null,
            x_fill: fill, y_fill: fill, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE,
        });
        if (xAlign !== undefined) {
            b.set_x_align(xAlign);
        }
        if (yAlign !== undefined) {
            b.set_y_align(yAlign);
        }
        if (name) {
            b.name = name;
        }
        return b;
    }

    // Round (or rounded) plate with a glyph exactly in its middle.
    disc(glyph, size, { bg = 'track', radius = size / 2, border = '' } = {}) {
        glyph.name = 'sp-glyph';
        const col = this.pal[bg] ? this.c(bg) : bg;
        return this.bin(glyph, {
            style: `width: ${size}px; height: ${size}px; border-radius: ${radius}px; background-color: ${col};${border}`,
            xAlign: Clutter.ActorAlign.CENTER, yAlign: Clutter.ActorAlign.CENTER, name: 'sp-disc',
        });
    }

    // A drawn glyph from glyphs.js, coloured from the palette. set(name) draws another one.
    glyph(name, size = 16, color = 'dim') {
        let shown = name;
        const col = typeof color === 'string' ? this.pal[color] || Pal.rgb(color) : color;
        const a = this.canvas(size, size, (cr, w, h) => Glyphs.paint(shown, cr, w, h, col));
        a.setGlyph = n => {
            if (n !== shown) {
                shown = n;
                a.queue_repaint();
            }
        };
        a.x_align = Clutter.ActorAlign.CENTER;
        a.y_align = Clutter.ActorAlign.CENTER;
        return a;
    }

    spacer(w = 0, h = 0, expand = false) {
        return new St.Widget({ style: `width: ${w}px; height: ${h}px;`, x_expand: expand });
    }

    // Pressable surface: hover tint, press squash, bloom light at the click point.
    button({ child = null, style = '', hover = null, radius = 12, onClick = null, name, styleClass, bloom = true, press = 0.94, expand = false, canFocus = true, accessible, fill = false } = {}) {
        const hoverStyle = hover === null ? `background-color: ${this.c('glow')};` : hover;
        const btn = new St.Button({
            style: `border-radius: ${radius}px;` + style,
            reactive: true,
            track_hover: true,
            can_focus: canFocus,
            x_expand: expand,
            x_fill: fill,
            y_fill: fill,
            child,
        });
        if (name) {
            btn.name = name;
        }
        if (styleClass) {
            btn.add_style_class_name(styleClass);
        }
        if (accessible) {
            btn.accessible_name = accessible;
        }
        btn._spBase = `border-radius: ${radius}px;` + style;
        btn._spHover = hoverStyle;
        btn.connect('destroy', () => M.cancel(btn));
        btn.connect('notify::hover', () => {
            btn.set_style((btn._spBase + (btn.hover ? btn._spHover : '')) || null);
            if (!btn.hover && btn._spPressed) {
                this._release(btn);
            }
        });
        btn.connect('button-press-event', (_a, ev) => {
            if (ev.get_button && ev.get_button() !== 1) {
                return Clutter.EVENT_PROPAGATE;
            }
            if (takenByChild('press', btn, ev.get_time())) {
                return Clutter.EVENT_PROPAGATE;
            }
            if (press) {
                btn._spPressed = true;
                btn.set_pivot_point(0.5, 0.5);
                M.springTo(btn, 'scale_x', press, M.Motion.feedback);
                M.springTo(btn, 'scale_y', press, M.Motion.feedback);
            }
            if (bloom) {
                const [x, y] = ev.get_coords();
                const a = this.dark ? 0.35 : 0.25;
                try {
                    Effects.bloom(btn, x, y, Object.assign({}, this.pal.accent, { a }), radius * this.S);
                } catch (e) {
                    global.logError(e);
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        btn.connect('button-release-event', () => {
            if (btn._spPressed) {
                this._release(btn);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        btn.connect('clicked', () => {
            if (!takenByChild('click', btn, global.get_current_time()) && onClick) {
                defer(() => onClick(btn));
            }
        });
        return btn;
    }

    restyle(btn, style) {
        btn._spBase = style;
        btn.set_style((style + (btn.hover ? btn._spHover : '')) || null);
    }

    _release(btn) {
        btn._spPressed = false;
        M.springTo(btn, 'scale_x', 1, M.Motion.bounce);
        M.springTo(btn, 'scale_y', 1, M.Motion.bounce);
    }

    iconButton(iconName, { size = 34, iconSize = 15, color = 'dim', onClick, name, accessible, style = '' } = {}) {
        return this.button({
            child: Glyphs.NAMES.includes(iconName) ? this.glyph(iconName, iconSize, color) : this.icon(iconName, iconSize, color),
            style: `width: ${size}px; height: ${size}px;` + style,
            hover: `background-color: ${this.c('track')};`,
            radius: size / 2,
            onClick,
            name,
            accessible,
            press: 0.9,
        });
    }

    // kind: 'primary' | 'normal' | 'quiet'
    textButton(text, { kind = 'normal', height = 34, width, icon, glyph, onClick, name, radius, size = 13 } = {}) {
        const bg = kind === 'primary' ? this.c('accent') : kind === 'normal' ? this.c('track') : 'transparent';
        const fg = kind === 'primary' ? 'onAccent' : kind === 'normal' ? 'text' : 'dim';
        const row = this.box({ spacing: 6, xAlign: Clutter.ActorAlign.CENTER });
        if (icon) {
            row.add_child(this.icon(icon, 14, fg));
        }
        if (glyph) {
            row.add_child(this.glyph(glyph, 16, fg));
        }
        row.add_child(this.label(text, { size, weight: 600, color: fg }));
        const r = radius !== undefined ? radius : Math.min(height / 2, 14);
        const hover = kind === 'primary'
            ? `background-color: ${Pal.css(Pal.mix(this.pal.accent, this.dark ? Pal.rgb('#ffffff') : Pal.rgb('#000000'), 0.12))};`
            : `background-color: ${this.c('raised')};`;
        return this.button({
            child: row,
            style: `background-color: ${bg}; height: ${height}px; padding: 0 12px;` + (width ? `width: ${width}px;` : ''),
            hover,
            radius: r,
            onClick,
            name,
            press: 0.95,
        });
    }

    card(child, { radius = 16, style = '', padding = '0', vertical = true, spacing = 0, name } = {}) {
        const b = this.box({ vertical, spacing, style: `background-color: ${this.c('card')}; border-radius: ${radius}px; padding: ${padding};` + style, name });
        if (child) {
            b.add_child(child);
        }
        return b;
    }

    // Rounded text field. Returns {actor, entry}.
    field({ hint = '', icon = null, size = 13, height = 40, radius, onActivate, onChange, name, style = '', width } = {}) {
        const r = radius !== undefined ? radius : Math.min(height / 2, 14);
        const wrap = this.box({
            spacing: 8,
            style: `background-color: ${this.c('well')}; border-radius: ${r}px; height: ${height}px; padding: 0 14px;` + (width ? `width: ${width}px;` : '') + style,
            reactive: true,
        });
        if (icon) {
            wrap.add_child(this.icon(icon, 15, 'dim'));
        }
        const hintLabel = this.label(hint, { size, color: 'faint' });
        const entry = new St.Entry({
            style: this.font(size, 400, 'text') + `background: transparent; border: none; box-shadow: none; padding: 0; caret-color: ${this.c('accent')}; selection-background-color: ${this.c('accent', 0.4)}; selected-color: ${this.c('text')};`,
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            hint_actor: hintLabel,
        });
        if (name) {
            entry.name = name;
        }
        wrap.add_child(entry);
        const focusStyle = () => {
            const focused = global.stage.get_key_focus() === entry.clutter_text;
            wrap.set_style(`spacing: 8px; background-color: ${this.c(focused ? 'raised' : 'well')}; border-radius: ${r}px; height: ${height}px; padding: 0 14px;` + (width ? `width: ${width}px;` : '') + style);
        };
        entry.clutter_text.connect('key-focus-in', focusStyle);
        entry.clutter_text.connect('key-focus-out', focusStyle);
        wrap.connect('button-press-event', () => {
            global.stage.set_key_focus(entry.clutter_text);
            return Clutter.EVENT_PROPAGATE;
        });
        if (onActivate) {
            entry.clutter_text.connect('activate', () => {
                const text = entry.get_text();
                defer(() => onActivate(text, entry));
            });
        }
        if (onChange) {
            entry.clutter_text.connect('text-changed', () => onChange(entry.get_text(), entry));
        }
        return { actor: wrap, entry };
    }

    // Track an X position relative to `actor` while the pointer is held (works under modal).
    _drag(actor, ev, onRatio) {
        const ratioAt = x => {
            const [ax] = actor.get_transformed_position();
            const [aw] = actor.get_transformed_size();
            return aw > 0 ? Math.max(0, Math.min(1, (x - ax) / aw)) : 0;
        };
        onRatio(ratioAt(ev.get_coords()[0]), false);
        const id = global.stage.connect('captured-event', (_s, e) => {
            const t = e.type();
            if (t === Clutter.EventType.MOTION) {
                onRatio(ratioAt(e.get_coords()[0]), false);
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE) {
                global.stage.disconnect(id);
                actor._spDragId = 0;
                onRatio(ratioAt(e.get_coords()[0]), true);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        actor._spDragId = id;
        if (!actor._spDragHooked) {
            actor._spDragHooked = true;
            actor.connect('destroy', () => {
                if (actor._spDragId) {
                    global.stage.disconnect(actor._spDragId);
                    actor._spDragId = 0;
                }
            });
        }
    }

    // Thick slider: accent fill (min = height) with the icon inside. Returns {actor, set(v)}.
    slider({ width, height = 36, radius = 14, value = 0, icon = null, onChange, name } = {}) {
        const track = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            style: `background-color: ${this.c('track')}; border-radius: ${radius}px; width: ${width}px; height: ${height}px;`,
            reactive: true,
        });
        if (name) {
            track.name = name;
        }
        const fill = new St.Widget({ x: 0, y: 0 });
        track.add_child(fill);
        const ic = icon ? this.icon(icon, 16, 'onAccent') : null;
        if (ic) {
            ic.name = 'sp-slider-glyph';
            ic.set_position(Math.round(12 * this.S), Math.round((height - 16) / 2 * this.S));
            track.add_child(ic);
        }
        let cur = -1;
        const set = v => {
            v = Math.max(0, Math.min(1, Number(v) || 0));
            if (Math.abs(v - cur) < 0.001) {
                return;
            }
            cur = v;
            const w = Math.round(height + (width - height) * v);
            fill.set_style(`background-color: ${this.c('accent')}; border-radius: ${radius}px; width: ${w}px; height: ${height}px;`);
        };
        set(value);
        track.connect('button-press-event', (_a, ev) => {
            this._drag(track, ev, (r, end) => {
                set(r);
                if (onChange) {
                    onChange(r, end);
                }
            });
            return Clutter.EVENT_STOP;
        });
        track.connect('scroll-event', (_a, ev) => {
            const d = ev.get_scroll_direction();
            let r = cur;
            if (d === Clutter.ScrollDirection.UP) {
                r += 0.05;
            } else if (d === Clutter.ScrollDirection.DOWN) {
                r -= 0.05;
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
            r = Math.max(0, Math.min(1, r));
            set(r);
            if (onChange) {
                onChange(r, true);
            }
            return Clutter.EVENT_STOP;
        });
        return { actor: track, set, get value() { return cur; }, setIcon: n => ic && (ic.icon_name = n) };
    }

    // Thin seek bar 4px with a knob. Returns {actor, set(v)}.
    progress({ width, value = 0, color, knob = true, knobColor, height = 4, onSeek } = {}) {
        const S = this.S;
        const H = 14;
        const root = new St.Widget({ layout_manager: new Clutter.FixedLayout(), style: `width: ${width}px; height: ${H}px;`, reactive: !!onSeek });
        let col = color || this.c('accent');
        let dotCol = knobColor || Pal.css(Pal.mix(this.pal.accent, this.pal.text, 0.3));
        const rail = new St.Widget({ style: `background-color: ${this.c('track')}; border-radius: ${height / 2}px; width: ${width}px; height: ${height}px;` });
        const fill = new St.Widget();
        const dot = new St.Widget();
        const paintDot = () => dot.set_style(`background-color: ${dotCol}; border-radius: 5px; width: 10px; height: 10px;`);
        paintDot();
        rail.set_position(0, Math.round(5 * S));
        fill.set_position(0, Math.round(5 * S));
        root.add_child(rail);
        root.add_child(fill);
        if (knob) {
            root.add_child(dot);
        }
        let cur = -1;
        const set = v => {
            v = Math.max(0, Math.min(1, Number(v) || 0));
            if (Math.abs(v - cur) < 0.0005) {
                return;
            }
            cur = v;
            const w = Math.max(4, Math.round(width * v));
            fill.set_style(`background-color: ${col}; border-radius: ${height / 2}px; width: ${w}px; height: ${height}px;`);
            dot.set_position(Math.round((width * v - 5) * S), Math.round(2 * S));
        };
        set(value);
        if (onSeek) {
            root.connect('button-press-event', (_a, ev) => {
                this._drag(root, ev, (r, end) => {
                    set(r);
                    if (end) {
                        onSeek(r);
                    }
                });
                return Clutter.EVENT_STOP;
            });
        }
        const tint = (c, d) => {
            col = c;
            dotCol = d;
            paintDot();
            const v = cur;
            cur = -1;
            set(v);
        };
        return { actor: root, set, tint };
    }

    // Segmented control. items [{label, on, onClick, name}] -> {actor, setLabels(labels), setOn(i)}
    segments(items, { height = 36, width } = {}) {
        const root = this.box({ spacing: 3, style: `background-color: ${this.c('well')}; border-radius: 12px; padding: 3px; height: ${height}px;` + (width ? `width: ${width}px;` : '') });
        const cells = items.map((it, i) => {
            const l = this.label(it.label, { size: 12.5, weight: it.on ? 600 : 400, color: it.on ? 'text' : 'dim', xAlign: Clutter.ActorAlign.CENTER });
            const b = this.button({
                child: l,
                style: `background-color: ${it.on ? this.c('raised') : 'transparent'};`,
                hover: it.on ? '' : `background-color: ${this.c('glow')};`,
                radius: 9.5,
                expand: true,
                fill: false,
                onClick: () => it.onClick && it.onClick(i),
                name: it.name,
                press: 0.97,
            });
            b._spLabel = l;
            root.add_child(b);
            return b;
        });
        return {
            actor: root,
            setLabels: labels => labels.forEach((t, i) => cells[i] && cells[i]._spLabel.set_text(t)),
        };
    }

    // Cairo drawing area; draw(cr, w, h) in physical px.
    canvas(width, height, draw) {
        const area = new St.DrawingArea({ style: `width: ${width}px; height: ${height}px;` });
        area.connect('repaint', a => {
            const cr = a.get_context();
            const [w, h] = a.get_surface_size();
            try {
                draw(cr, w, h);
            } catch (e) {
                global.logError(e);
            }
            cr.$dispose();
        });
        return area;
    }

    setSource(cr, color, alpha) {
        const [r, g, b, a] = rgb01(color, alpha);
        cr.setSourceRGBA(r, g, b, a);
    }

    // Line chart with soft fill. values 0..1. Returns {actor, set(values, color?)}
    chart(width, height, { color, fill = true, stroke = 2 } = {}) {
        let data = [];
        let col = color || this.pal.accent;
        const area = this.canvas(width, height, (cr, w, h) => {
            if (data.length < 2) {
                return;
            }
            const S = this.S;
            const lw = stroke * S;
            const n = data.length;
            const pts = data.map((v, i) => [i / (n - 1) * w, h - lw - Math.max(0, Math.min(1, v)) * (h - 2 * lw)]);
            const path = () => {
                cr.moveTo(pts[0][0], pts[0][1]);
                for (let i = 1; i < n; i++) {
                    const [x0, y0] = pts[i - 1];
                    const [x1, y1] = pts[i];
                    const mx = (x0 + x1) / 2;
                    cr.curveTo(mx, y0, mx, y1, x1, y1);
                }
            };
            if (fill) {
                path();
                cr.lineTo(w, h);
                cr.lineTo(0, h);
                cr.closePath();
                const g = new Cairo.LinearGradient(0, 0, 0, h);
                const [r, gg, b] = rgb01(col);
                g.addColorStopRGBA(0, r, gg, b, 0.28);
                g.addColorStopRGBA(1, r, gg, b, 0);
                cr.setSource(g);
                cr.fill();
            }
            path();
            this.setSource(cr, col, 1);
            cr.setLineWidth(lw);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.stroke();
        });
        return {
            actor: area,
            set: (values, color2) => {
                data = values.slice();
                if (color2) {
                    col = color2;
                }
                area.queue_repaint();
            },
        };
    }

    // Ring gauge (12 o'clock, clockwise). Returns {actor, set(v, color?)}
    ring(size, stroke, { color } = {}) {
        let v = 0;
        let col = color || this.pal.accent;
        const area = this.canvas(size, size, (cr, w, h) => {
            const lw = stroke * this.S;
            const r = Math.min(w, h) / 2 - lw / 2;
            cr.setLineWidth(lw);
            cr.setLineCap(Cairo.LineCap.ROUND);
            this.setSource(cr, this.pal.track);
            cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
            cr.stroke();
            if (v > 0.001) {
                this.setSource(cr, col, 1);
                cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, v));
                cr.stroke();
            }
        });
        return {
            actor: area,
            set: (nv, c2) => {
                v = Math.max(0, Math.min(1, Number(nv) || 0));
                if (c2) {
                    col = c2;
                }
                area.queue_repaint();
            },
        };
    }

    // Colour for a load fraction (accent -> warn -> bad)
    load(v) {
        return v > 0.9 ? this.pal.bad : v > 0.75 ? this.pal.warn : this.pal.accent;
    }

    appIcon(app, size) {
        try {
            if (app) {
                return app.create_icon_texture(size);
            }
        } catch (_e) {
            // fall through
        }
        return new St.Icon({ icon_name: 'application-x-executable', icon_size: size });
    }

    // Empty state: glyph, title, subtitle in the middle of the given height.
    empty(glyph, title, sub, height) {
        const inner = this.box({ vertical: true, spacing: 5 });
        const g = this.glyph(glyph, 22, 'dim');
        inner.add_child(g);
        inner.add_child(this.spacer(0, 2));
        inner.add_child(this.label(title, { size: 13, weight: 600, color: 'dim', xAlign: Clutter.ActorAlign.CENTER }));
        if (sub) {
            inner.add_child(this.label(sub, { size: 12.5, color: 'faint', xAlign: Clutter.ActorAlign.CENTER }));
        }
        return this.bin(inner, { style: `height: ${height}px;`, expand: true });
    }

    // Album art: file:// image (rounded) or a music glyph on `track`.
    art(artUrl, size, radius) {
        if (artUrl && artUrl.startsWith('file://')) {
            try {
                const f = Gio.File.new_for_uri(artUrl);
                if (f.query_exists(null)) {
                    return new St.Widget({ style: `width: ${size}px; height: ${size}px; border-radius: ${radius}px; background-image: url("${artUrl}"); background-size: cover; background-position: center;` });
                }
            } catch (_e) {
                // fallback below
            }
        }
        return this.bin(this.icon('audio-x-generic-symbolic', Math.round(size * 0.4), 'dim'), {
            style: `width: ${size}px; height: ${size}px; border-radius: ${radius}px; background-gradient-direction: vertical; background-gradient-start: ${this.c('accent', 0.55)}; background-gradient-end: ${this.c('accent', 0.18)};`,
        });
    }

    scroll(child, { height, width } = {}) {
        const sv = new St.ScrollView({
            style: `height: ${height}px;` + (width ? `width: ${width}px;` : ''),
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            enable_mouse_scrolling: true,
        });
        try {
            sv.overlay_scrollbars = true;
        } catch (_e) {
            // property missing on this St
        }
        sv.get_vscroll_bar().opacity = 0; // the wheel scrolls; a bar would cover the last column
        if (typeof sv.add_actor === 'function') {
            sv.add_actor(child);
        } else {
            sv.add_child(child);
        }
        return sv;
    }
}

module.exports = { Kit, FONT, rgb01, spawn, have, firstCmd, defer, dropDeferred };
