'use strict';

// Smooth Pro for Cinnamon — the floating island bar.
// One Glass per island. Home + apps sit at the left edge of the primary monitor, CPU | RAM | network |
// AI limits | music | tray | status at the right edge. Springs move everything (emerge wave, home
// button morph, lens, press/hop/bloom). Original code; numbers follow Smooth Pro for Windows.
// The contents of the right group are built in barparts.js.

const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const Pango = imports.gi.Pango;
const St = imports.gi.St;
const Cinnamon = imports.gi.Cinnamon;
const AppFavorites = imports.ui.appFavorites;
const Main = imports.ui.main;

const L = require('./logic');
const Pal = require('./palette');
const M = require('./motion');
const FX = require('./effects');
const { Glass } = require('./glass');
const { WindowPicker } = require('./winpicker');
const { Tooltip } = require('./tooltip');
const Glyphs = require('./glyphs');
const {
    cssOf, rgbaOf, withAlpha, mixC, src, roundRect, paintRing, paintAlarm, paintBell, volumeIconName, sameShape,
} = require('./barpaint');

// Geometry in logical px (spec §1).
const G = {
    islandH: 36,
    pillH: 42,
    gap: 4,
    side: 8,
    bottom: 8,
    top: 8,
    slot: 42,
    icon: 26,
    appsPad: 9,
    maxApps: 30,
    minApps: 5,
    groupGap: 24,
    lensReach: 92,
    lensMax: 1.4,
    hopUp: 10,
};
const STRIP = G.bottom + G.islandH + G.top;
const FONT = 'Inter, sans-serif';
const LEFT = ['pill', 'apps'];
const RIGHT = ['cpu', 'ram', 'net', 'ai', 'media', 'tray', 'status'];
const ISLANDS = LEFT.concat(RIGHT);
const HOVER_REPORTED = new Set(['cpu', 'ram', 'net', 'ai', 'media']);
// Their items have clicks of their own.
const OWN_CLICKS = new Set(['apps', 'tray', 'status']);
const HOP_EVERY_MS = 1100;
const HOP_MAX_US = 6e6;
const WAVE_TICK_MS = 110;

function scaleFactor() {
    try {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
    } catch (_e) {
        return 1;
    }
}

function logErr(e, where) {
    try {
        global.logError(`smooth-pro bar${where ? ` (${where})` : ''}: ${e && e.message ? e.message : e}`);
    } catch (_e) {
        // Logging must never throw.
    }
}

class SmoothBar {
    constructor({
        palette,
        backdrop = null,
        onIslandClick = null,
        onIslandHover = null,
        onPillScroll = null,
        onDismissToast = null,
        isPanelOpen = null,
        onAppAction = null,
        actions = {},
        autohide = false,
    } = {}) {
        this._pal = palette;
        this._backdrop = backdrop;
        this._onIslandClick = onIslandClick;
        this._onIslandHover = onIslandHover;
        this._onPillScroll = onPillScroll;
        this._onDismissToast = onDismissToast;
        this._isPanelOpenFn = isPanelOpen;
        this._onAppAction = onAppAction;
        this._actions = actions;
        this._tip = new Tooltip(palette);
        this._dropped = new Set();
        this._appLimit = G.maxApps;

        this._destroyed = false;
        this._signals = [];
        this._ahSignals = [];
        this._sources = new Set();
        this._styled = new Map();
        this._areas = new Set();
        this._animObjs = new Set();
        this.islands = {};
        this.pillState = 'idle';
        this._pillPart = null;
        this._vm = null;
        this._visible = false;
        this._autohide = false;
        this._ahInit = false;
        this._summoned = false;
        this._wasFullscreen = false;
        this._slots = new Map();
        this._hops = new Map();
        this._lens = null;
        this._row = null;
        this._hideId = 0;
        this._appsIdleId = 0;
        this._evalIdleId = 0;
        this._summonId = 0;
        this._leavePollId = 0;
        this._ahPollId = 0;
        this._edge = null;

        this._sf = scaleFactor();
        this._mountStrut();
        this._build();
        this._connect();
        this.setAutohide(autohide);
        if (!this._autohide || !this._windowsOverlap()) {
            this.emerge(this._centreX());
        } else {
            this._edgeShow();
        }
    }

    // ------------------------------------------------------------------ small utilities
    get visible() {
        return this._visible;
    }

    _S(n) {
        return Math.round(n * this._sf);
    }

    _on(obj, sig, fn, list = this._signals) {
        if (!obj || typeof obj.connect !== 'function') {
            return 0;
        }
        try {
            const id = obj.connect(sig, fn);
            list.push([obj, id]);
            return id;
        } catch (_e) {
            return 0;
        }
    }

    _disconnectAll(list) {
        for (const [obj, id] of list) {
            try {
                obj.disconnect(id);
            } catch (_e) {
                // Already gone.
            }
        }
        list.length = 0;
    }

    _timeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.round(ms)), () => {
            if (this._destroyed) {
                this._sources.delete(id);
                return GLib.SOURCE_REMOVE;
            }
            let again = false;
            try {
                again = fn() === true;
            } catch (e) {
                logErr(e, 'timeout');
            }
            if (!again) {
                this._sources.delete(id);
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
        this._sources.add(id);
        return id;
    }

    // Right after the current signal, before the next frame is painted.
    _soon(fn) {
        return this._idle(fn, GLib.PRIORITY_DEFAULT);
    }

    _idle(fn, priority = GLib.PRIORITY_DEFAULT_IDLE) {
        const id = GLib.idle_add(priority, () => {
            this._sources.delete(id);
            if (!this._destroyed) {
                try {
                    fn();
                } catch (e) {
                    logErr(e, 'idle');
                }
            }
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    _clear(id) {
        if (id && this._sources.has(id)) {
            GLib.source_remove(id);
            this._sources.delete(id);
        }
        return 0;
    }

    _monitor() {
        return Main.layoutManager.primaryMonitor || { x: 0, y: 0, width: 1920, height: 1080 };
    }

    _centreX() {
        const m = this._monitor();
        return m.x + m.width / 2;
    }

    _pointerX() {
        try {
            return global.get_pointer()[0];
        } catch (_e) {
            return this._centreX();
        }
    }

    _isPanelOpen() {
        try {
            return Boolean(this._isPanelOpenFn && this._isPanelOpenFn());
        } catch (_e) {
            return false;
        }
    }

    _bloomColor() {
        return withAlpha(this._pal.accent, this._pal.dark === false ? 0.25 : 0.35);
    }

    // ------------------------------------------------------------------ styled parts
    _roleColor(role) {
        const p = this._pal;
        switch (role) {
        case 'dim': return p.dim;
        case 'faint': return p.faint;
        case 'accent': return p.accent;
        case 'warn': return p.warn;
        case 'bad': return p.bad;
        case 'good': return p.good;
        default: return p.text;
        }
    }

    _register(actor, entry) {
        entry.actor = actor;
        this._styled.set(actor, entry);
        actor.connect('destroy', () => this._styled.delete(actor));
        this._restyle(entry);
        return actor;
    }

    _restyle(e) {
        try {
            if (e.kind === 'label') {
                e.actor.set_style(`font-family: ${FONT}; font-size: ${e.size}px; font-weight: ${e.weight};`
                    + ` color: ${cssOf(this._roleColor(e.role))};`);
            } else if (e.kind === 'icon') {
                e.actor.set_style(`color: ${cssOf(this._roleColor(e.role))};`);
            } else if (e.kind === 'custom') {
                e.apply(this._pal);
            }
        } catch (err) {
            logErr(err, 'restyle');
        }
    }

    _setRole(actor, role) {
        const e = this._styled.get(actor);
        if (e && e.role !== role) {
            e.role = role;
            this._restyle(e);
        }
    }

    _label(text, size, weight, role, { ellipsize = false } = {}) {
        const l = new St.Label({ text, y_align: Clutter.ActorAlign.CENTER });
        l.clutter_text.single_line_mode = true;
        l.clutter_text.ellipsize = ellipsize ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE;
        // Clutter keeps the old width when the text changes before the first allocation.
        l.clutter_text.connect('text-changed', c => c.queue_relayout());
        return this._register(l, { kind: 'label', size, weight, role });
    }

    _icon(name, size, role) {
        const i = new St.Icon({ icon_name: name, icon_size: size, y_align: Clutter.ActorAlign.CENTER });
        return this._register(i, { kind: 'icon', role });
    }

    _custom(actor, apply) {
        return this._register(actor, { kind: 'custom', apply });
    }

    _area(w, h, painter) {
        const sf = this._sf;
        const a = new St.DrawingArea({
            width: Math.round(w * sf),
            height: Math.round(h * sf),
            y_align: Clutter.ActorAlign.CENTER,
        });
        a.connect('repaint', (area) => {
            const cr = area.get_context();
            try {
                cr.scale(sf, sf);
                painter(cr, w, h);
            } catch (e) {
                logErr(e, 'paint');
            } finally {
                cr.$dispose();
            }
        });
        this._areas.add(a);
        a.connect('destroy', () => this._areas.delete(a));
        return a;
    }

    _gap(n) {
        return new St.Widget({ width: Math.max(0, Math.round(n * this._sf)), height: 1, y_align: Clutter.ActorAlign.CENTER });
    }

    _flow() {
        const box = new St.BoxLayout({
            vertical: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        return {
            box,
            gap: (n) => box.add_child(this._gap(n)),
            add: (a) => {
                box.add_child(a);
                return a;
            },
        };
    }

    // Fix a label's width to the width of `template` so values never make islands jitter.
    _sized(label, template, extra = 2) {
        const cur = label.text;
        label.set_width(-1);
        label.text = template.replace(/8/g, '0'); // the widest digit
        const [, nat] = label.get_preferred_width(-1);
        label.text = cur;
        label.set_width(Math.ceil(nat) + Math.round(extra * this._sf));
    }

    // ------------------------------------------------------------------ chrome / strut
    _mountStrut() {
        this.actor = new St.Widget({ name: 'smooth-pro-bar', reactive: false });
        Main.layoutManager.addChrome(this.actor, {
            affectsStruts: true,
            affectsInputRegion: false,
            visibleInFullscreen: false,
        });
        this._strutOn = true;
        this._positionStrut();
    }

    _positionStrut() {
        if (!this.actor) {
            return;
        }
        const m = this._monitor();
        const h = this._S(STRIP);
        this.actor.set_position(m.x, m.y + m.height - h);
        this.actor.set_size(m.width, h);
    }

    _setStrut(on) {
        if (!this.actor || this._strutOn === on) {
            return;
        }
        this._strutOn = on;
        try {
            Main.layoutManager._chrome.modifyActorParams(this.actor, { affectsStruts: on });
        } catch (_e) {
            try {
                Main.layoutManager.removeChrome(this.actor);
                Main.layoutManager.addChrome(this.actor, {
                    affectsStruts: on,
                    affectsInputRegion: false,
                    visibleInFullscreen: false,
                });
            } catch (e) {
                logErr(e, 'strut');
            }
        }
    }

    // ------------------------------------------------------------------ building
    _build() {
        this._lens = null;
        try {
            this._lens = new FX.Lens();
        } catch (e) {
            logErr(e, 'lens');
        }
        this._buildPill();
        this._buildApps();
        this._buildRight();
        if (!this._picker) {
            this._picker = new WindowPicker({
                palette: this._pal,
                backdrop: this._backdrop,
                onNewWindow: (app) => this._launch(app, null),
            });
        }
        this._refreshApps(false);
        this._layout(null);
        for (const n of ISLANDS) {
            this.islands[n].glass.actor.opacity = 0;
        }
    }

    _makeIsland(name, h) {
        const glass = new Glass({
            name: `smooth-pro-${name}`,
            kind: 'island',
            palette: this._pal,
            backdrop: this._backdrop,
            reactive: true,
        });
        const actor = glass.actor;
        if (!actor.name) {
            actor.name = `smooth-pro-${name}`;
        }
        actor.reactive = true;
        Main.layoutManager.addChrome(actor, {
            affectsInputRegion: true,
            affectsStruts: false,
            visibleInFullscreen: false,
        });
        const wrap = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        glass.content.add_child(wrap);
        const isl = { name, glass, wrap, box: null, h: this._S(h), hover: false, pressed: false, target: null, shown: true };
        this.islands[name] = isl;
        this._wireIsland(isl);
        return isl;
    }

    _setBox(isl, box) {
        isl.wrap.add_child(box);
        isl.box = box;
    }

    _wireIsland(isl) {
        const a = isl.glass.actor;
        a.connect('enter-event', () => {
            this._hover(isl, true);
            return Clutter.EVENT_PROPAGATE;
        });
        a.connect('leave-event', (_a, ev) => {
            let rel = null;
            try {
                rel = ev.get_related();
            } catch (_e) {
                rel = null;
            }
            this._hover(isl, Boolean(rel && a.contains(rel)));
            return Clutter.EVENT_PROPAGATE;
        });
        a.connect('button-press-event', (_a, ev) => {
            if (ev.get_button() === 1) {
                isl.pressed = true;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        a.connect('button-release-event', (_a, ev) => {
            if (ev.get_button() !== 1 || !isl.pressed) {
                return Clutter.EVENT_PROPAGATE;
            }
            isl.pressed = false;
            if (OWN_CLICKS.has(isl.name)) {
                return Clutter.EVENT_STOP;
            }
            const [x, y] = ev.get_coords();
            try {
                FX.bloom(a, x, y, this._bloomColor(), isl.h / 2);
            } catch (e) {
                logErr(e, 'bloom');
            }
            this._click(isl.name);
            return Clutter.EVENT_STOP;
        });
        if (isl.name === 'apps') {
            a.connect('motion-event', (_a, ev) => {
                if (this._lens) {
                    this._lens.follow(ev.get_coords()[0]);
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }
        if (isl.name === 'pill') {
            a.connect('scroll-event', (_a, ev) => {
                let d = 0;
                const dir = ev.get_scroll_direction();
                if (dir === Clutter.ScrollDirection.UP) {
                    d = 1;
                } else if (dir === Clutter.ScrollDirection.DOWN) {
                    d = -1;
                } else if (dir === Clutter.ScrollDirection.SMOOTH) {
                    const [, dy] = ev.get_scroll_delta();
                    d = dy < 0 ? 1 : (dy > 0 ? -1 : 0);
                }
                if (d && this._onPillScroll) {
                    this._onPillScroll(d);
                }
                return Clutter.EVENT_STOP;
            });
        }
    }

    _hover(isl, inside) {
        if (this._destroyed || isl.hover === inside) {
            return;
        }
        isl.hover = inside;
        if (!inside) {
            isl.pressed = false;
        }
        try {
            isl.glass.setHover(inside);
        } catch (e) {
            logErr(e, 'hover');
        }
        if (isl.name === 'apps' && this._lens) {
            if (inside) {
                this._lens.follow(this._pointerX());
            }
            this._lens.strength(inside ? 1 : 0);
        }
        if (!HOVER_REPORTED.has(isl.name) || !this._onIslandHover) {
            return;
        }
        this._onIslandHover(isl.name, this.getIslandRect(isl.name), inside);
    }

    _click(name) {
        if (this._onIslandClick) {
            this._onIslandClick(name, this.getIslandRect(name));
        }
    }

    // ------------------------------------------------------------------ apps island
    _buildApps() {
        const isl = this._makeIsland('apps', G.islandH);
        const f = this._flow();
        f.gap(G.appsPad);
        this._startSlot = this._buildStartSlot();
        f.add(this._startSlot.actor);
        this._appsRow = new St.BoxLayout({ vertical: false, y_align: Clutter.ActorAlign.CENTER });
        f.add(this._appsRow);
        f.gap(G.appsPad);
        this._setBox(isl, f.box);
    }

    _slotFrame(name) {
        const sf = this._sf;
        const W = Math.round(G.slot * sf);
        const H = Math.round(G.islandH * sf);
        const I = Math.round(G.icon * sf);
        const iconY = Math.round((H - I) / 2 - 2 * sf);
        const actor = new St.Widget({
            name,
            reactive: true,
            width: W,
            height: H,
            layout_manager: new Clutter.FixedLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        const hi = new St.Widget({
            x: Math.round(2 * sf),
            y: Math.round(2 * sf),
            width: W - Math.round(4 * sf),
            height: H - Math.round(4 * sf),
        });
        actor.add_child(hi);
        const outer = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x: Math.round((W - I) / 2),
            y: iconY,
            width: I,
            height: I,
        });
        outer.set_pivot_point(0.5, 1.0);
        actor.add_child(outer);
        const inner = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            width: I,
            height: I,
        });
        inner.set_pivot_point(0.5, 1.0);
        outer.add_child(inner);
        const dot = new St.Widget({
            x: Math.round(W / 2),
            y: iconY + I + Math.round(1.5 * sf),
            width: 0,
            height: Math.max(1, Math.round(3 * sf)),
            opacity: 0,
        });
        actor.add_child(dot);
        const badge = new St.Label({
            text: '',
            x: W - Math.round(15 * sf),
            y: Math.round(2 * sf),
            reactive: false,
            visible: false,
        });
        actor.add_child(badge);
        const slot = { actor, hi, outer, inner, dot, badge, W, dotAnim: { w: 0 }, dotRole: 'none', winCount: 0, pressed: 0, entry: null, hoverTimer: 0 };
        this._animObjs.add(slot.dotAnim);
        if (this._lens) {
            try {
                this._lens.attach(outer, { reach: G.lensReach * sf, max: G.lensMax });
            } catch (e) {
                logErr(e, 'lens attach');
            }
        }
        return slot;
    }

    _wireSlot(slot, onAction) {
        const a = slot.actor;
        a.connect('button-press-event', (_a, ev) => {
            const b = ev.get_button();
            if (b === 1 || b === 2) {
                slot.pressed = b;
                try {
                    FX.press(slot.inner);
                } catch (e) {
                    logErr(e, 'press');
                }
            }
            return Clutter.EVENT_STOP;
        });
        a.connect('button-release-event', (_a, ev) => {
            const b = ev.get_button();
            if (slot.pressed && slot.pressed === b) {
                slot.pressed = 0;
                try {
                    FX.release(slot.inner);
                    const [x, y] = ev.get_coords();
                    FX.bloom(slot.hi, x, y, this._bloomColor(), 11 * this._sf);
                } catch (e) {
                    logErr(e, 'release');
                }
                onAction(b);
            }
            return Clutter.EVENT_STOP;
        });
        a.connect('leave-event', (_a, ev) => {
            let rel = null;
            try {
                rel = ev.get_related();
            } catch (_e) {
                rel = null;
            }
            if (slot.pressed && !(rel && a.contains(rel))) {
                slot.pressed = 0;
                try {
                    FX.release(slot.inner);
                } catch (_e) {
                    // Ignore.
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _buildStartSlot() {
        const slot = this._slotFrame('smooth-pro-start-btn');
        const sf = this._sf;
        const sq = 8;
        const gap = 2;
        const total = sq * 2 + gap;
        const glyph = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            width: Math.round(total * sf),
            height: Math.round(total * sf),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const squares = [];
        for (let i = 0; i < 4; i++) {
            const s = new St.Widget({
                x: Math.round((i % 2) * (sq + gap) * sf),
                y: Math.round(Math.floor(i / 2) * (sq + gap) * sf),
                width: Math.round(sq * sf),
                height: Math.round(sq * sf),
            });
            glyph.add_child(s);
            squares.push(s);
        }
        this._custom(glyph, (p) => {
            let white = p.text;
            let violet = p.accent;
            try {
                white = Pal.rgb('#ffffff');
                violet = Pal.rgb('#b07cff');
            } catch (_e) {
                // Keep fallbacks.
            }
            const cols = [
                p.accent,
                mixC(p.accent, white, 0.55),
                mixC(p.accent, white, 0.75),
                mixC(p.accent, violet, 0.5),
            ];
            squares.forEach((s, i) => s.set_style(`background-color: ${cssOf(cols[i])}; border-radius: 2.5px;`));
        });
        slot.inner.add_child(glyph);
        this._wireSlot(slot, (b) => {
            if (b === 1) {
                this._click('start');
            }
        });
        return slot;
    }

    _collectApps() {
        const appSys = Cinnamon.AppSystem.get_default();
        const tracker = Cinnamon.WindowTracker.get_default();
        const favs = AppFavorites.getAppFavorites();
        let favMap = {};
        try {
            favMap = (favs && typeof favs.getFavoriteMap === 'function') ? (favs.getFavoriteMap() || {}) : {};
        } catch (_e) {
            favMap = {};
        }
        const focusWin = global.display ? global.display.focus_window : null;
        const runningById = new Map();
        const runningOrder = [];
        try {
            for (const wa of global.get_window_actors() || []) {
                const win = wa && wa.meta_window;
                if (!win || win.get_window_type() !== Meta.WindowType.NORMAL) {
                    continue;
                }
                if (win.is_skip_taskbar && win.is_skip_taskbar()) {
                    continue;
                }
                const app = tracker ? tracker.get_window_app(win) : null;
                const id = app && app.get_id ? app.get_id() : null;
                if (!id) {
                    continue;
                }
                if (!runningById.has(id)) {
                    runningById.set(id, { app, windows: [] });
                    runningOrder.push(id);
                }
                runningById.get(id).windows.push(win);
            }
        } catch (_e) {
            // Window list races during startup/shutdown are harmless.
        }
        const out = [];
        const seen = new Set();
        const push = (id, app) => {
            if (seen.has(id) || !app) {
                return;
            }
            seen.add(id);
            const run = runningById.get(id);
            const windows = run ? run.windows : [];
            out.push({
                id,
                app,
                windows,
                focused: Boolean(focusWin && windows.indexOf(focusWin) !== -1 && !focusWin.minimized),
                minimized: windows.length > 0 && windows.every(w => w.minimized),
            });
        };
        for (const id of Object.keys(favMap)) {
            push(id, favMap[id] || (appSys ? appSys.lookup_app(id) : null));
        }
        for (const id of runningOrder) {
            push(id, runningById.get(id).app);
        }
        if (out.length <= this._appLimit) {
            return out;
        }
        // Short of room: idle pinned apps go first, then the last ones opened.
        const keep = new Set(out.slice().sort((a, b) => Number(b.focused) - Number(a.focused)
            || Number(b.windows.length > 0) - Number(a.windows.length > 0)).slice(0, this._appLimit));
        return out.filter(e => keep.has(e));
    }

    _makeAppSlot(entry) {
        const slot = this._slotFrame(`smooth-pro-app-${entry.id}`);
        let icon = null;
        try {
            icon = entry.app.create_icon_texture(G.icon);
        } catch (_e) {
            icon = new St.Icon({ icon_name: 'application-x-executable', icon_size: G.icon });
        }
        if (icon) {
            icon.opacity = 255;
            icon.x_align = Clutter.ActorAlign.CENTER;
            icon.y_align = Clutter.ActorAlign.CENTER;
            slot.inner.add_child(icon);
        }
        slot.entry = entry;
        try {
            slot.actor.accessible_name = entry.app.get_name ? entry.app.get_name() : entry.id;
        } catch (_e) {
            // Optional.
        }
        this._wireSlot(slot, (b) => this._appAction(slot, b));
        slot.actor.connect('enter-event', () => {
            this._cancelSlotHover(slot);
            const e = slot.entry;
            if (!e || !e.app) {
                return Clutter.EVENT_PROPAGATE;
            }
            const wins = this._appWindows(e.app);
            if (wins.length > 1) {
                slot.hoverTimer = this._timeout(260, () => {
                    slot.hoverTimer = 0;
                    const cur = this._appWindows(e.app);
                    if (cur.length > 1 && this._picker && (!this._isPanelOpenFn || !this._isPanelOpenFn())) {
                        this._showWindowPicker(slot, e.app, cur);
                    }
                    return false;
                });
            }
            return Clutter.EVENT_PROPAGATE;
        });
        slot.actor.connect('leave-event', () => {
            this._cancelSlotHover(slot);
            if (this._picker && slot.entry && this._picker.openAppId === slot.entry.id) {
                this._picker.scheduleHide();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        slot.actor.connect('scroll-event', (_a, ev) => {
            const e = slot.entry;
            if (!e || !e.app) {
                return Clutter.EVENT_PROPAGATE;
            }
            const wins = this._appWindows(e.app);
            if (wins.length <= 1) {
                return Clutter.EVENT_PROPAGATE;
            }
            const dir = ev.get_scroll_direction();
            const step = dir === Clutter.ScrollDirection.UP ? -1 : (dir === Clutter.ScrollDirection.DOWN ? 1 : 0);
            if (step !== 0) {
                this._cycleAppWindow(wins, step);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        return slot;
    }

    _cancelSlotHover(slot) {
        if (slot && slot.hoverTimer) {
            slot.hoverTimer = this._clear(slot.hoverTimer);
        }
    }

    _slotAnchorRect(slot) {
        const [x, y] = slot.actor.get_transformed_position();
        const [w, h] = slot.actor.get_transformed_size();
        return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    }

    _showWindowPicker(slot, app, wins) {
        if (!this._picker) {
            return;
        }
        this._picker.show(app, wins, this._slotAnchorRect(slot));
    }

    _cycleAppWindow(wins, step) {
        const focus = global.display ? global.display.focus_window : null;
        const idx = focus ? wins.indexOf(focus) : -1;
        const next = wins[(idx + step + wins.length) % wins.length];
        if (!next) {
            return;
        }
        try {
            if (next.minimized && next.unminimize) {
                next.unminimize();
            }
            next.activate(global.get_current_time());
        } catch (err) {
            logErr(err, 'cycle window');
        }
    }

    _dropSlot(slot) {
        this._cancelSlotHover(slot);
        this._stopHop(slot.entry ? slot.entry.id : null);
        try {
            M.cancel(slot.dotAnim);
        } catch (_e) {
            // Ignore.
        }
        this._animObjs.delete(slot.dotAnim);
        if (this._lens) {
            try {
                this._lens.detach(slot.outer);
            } catch (_e) {
                // Ignore.
            }
        }
        slot.actor.destroy();
    }

    _queueRefreshApps() {
        if (this._destroyed || this._appsIdleId) {
            return;
        }
        this._appsIdleId = this._idle(() => {
            this._appsIdleId = 0;
            this._refreshApps(true);
        });
    }

    _refreshApps(animate) {
        if (this._destroyed || !this._appsRow) {
            return;
        }
        const entries = this._collectApps();
        const keep = new Set(entries.map(e => e.id));
        for (const [id, slot] of Array.from(this._slots.entries())) {
            if (!keep.has(id)) {
                this._slots.delete(id);
                this._dropSlot(slot);
            }
        }
        entries.forEach((e, idx) => {
            let slot = this._slots.get(e.id);
            if (!slot) {
                slot = this._makeAppSlot(e);
                this._slots.set(e.id, slot);
                this._appsRow.insert_child_at_index(slot.actor, idx);
                if (animate) {
                    this._appear(slot);
                }
            }
            slot.entry = e;
            if (this._appsRow.get_child_at_index(idx) !== slot.actor) {
                this._appsRow.set_child_at_index(slot.actor, idx);
            }
            const role = e.windows.length === 0 ? 'none' : (e.focused ? 'focused' : 'running');
            slot.winCount = e.windows.length;
            this._setIndicator(slot, role, animate);
            this._styleBadge(slot);
        });
        if (animate) {
            this._layout(M.Motion.panel);
        }
    }

    _appear(slot) {
        try {
            slot.inner.scale_x = 0.4;
            slot.inner.scale_y = 0.4;
            M.springProps(slot.inner, { scale_x: 1, scale_y: 1 }, M.Motion.bounce);
        } catch (_e) {
            slot.inner.scale_x = 1;
            slot.inner.scale_y = 1;
        }
    }

    _styleBadge(slot) {
        if (!slot.badge) {
            return;
        }
        if (slot.winCount > 1) {
            const p = this._pal;
            slot.badge.set_text(String(Math.min(slot.winCount, 9)));
            slot.badge.set_style(
                `background-color: ${cssOf(p.accent)}; color: ${cssOf(p.onAccent)}; `
                + 'font-size: 9.5px; font-weight: 700; border-radius: 7px; padding: 1px 4px; '
                + `border: 1px solid ${cssOf(p.solid)};`
            );
            slot.badge.show();
        } else {
            slot.badge.hide();
        }
    }

    _styleIndicator(slot) {
        const p = this._pal;
        const col = slot.dotRole === 'focused' ? p.accent : p.faint;
        slot.dot.set_style(`background-color: ${cssOf(col)}; border-radius: 1.5px;`);
        slot.hi.set_style(slot.dotRole === 'focused'
            ? `background-color: ${cssOf(p.raised, 0.5)}; border-radius: 11px;`
            : 'background-color: transparent; border-radius: 11px;');
    }

    _setIndicator(slot, role, animate) {
        if (slot.dotRole === role && slot._styledFor === this._pal) {
            return;
        }
        const prevRole = slot.dotRole;
        slot.dotRole = role;
        slot._styledFor = this._pal;
        this._styleIndicator(slot);
        if (prevRole === role) {
            return;
        }
        const target = role === 'focused' ? 14 : (role === 'running' ? 6 : 0);
        const apply = (w) => {
            const px = Math.max(0, Math.round(w * this._sf));
            slot.dot.set_width(px);
            slot.dot.set_x(Math.round(slot.W / 2 - px / 2));
        };
        if (role !== 'none' && slot.dotAnim.w <= 0) {
            slot.dotAnim.w = target === 14 ? 6 : 2;
        }
        let animated = false;
        if (animate) {
            try {
                M.springTo(slot.dotAnim, 'w', target, M.Motion.follow, { onUpdate: apply });
                M.fadeTo(slot.dot, role === 'none' ? 0 : 255, M.Motion.popover);
                animated = true;
            } catch (_e) {
                animated = false;
            }
        }
        if (!animated) {
            slot.dotAnim.w = target;
            apply(target);
            slot.dot.opacity = role === 'none' ? 0 : 255;
        }
    }

    _appWindows(app) {
        let wins = [];
        try {
            wins = (app.get_windows ? app.get_windows() : []) || [];
        } catch (_e) {
            wins = [];
        }
        return wins.filter(w => w && w.get_window_type && w.get_window_type() === Meta.WindowType.NORMAL
            && !(w.is_skip_taskbar && w.is_skip_taskbar()));
    }

    _launch(app, slot) {
        try {
            app.open_new_window(-1);
        } catch (_e) {
            try {
                app.activate();
            } catch (e) {
                logErr(e, 'launch');
                return;
            }
        }
        if (slot) {
            this._hopUntilWindow(slot);
        }
    }

    _appAction(slot, button) {
        const e = slot.entry;
        if (!e || !e.app) {
            return;
        }
        const app = e.app;
        if (this._onAppAction) {
            this._onAppAction();
        }
        if (button === 2) {
            this._launch(app, slot);
            return;
        }
        const wins = this._appWindows(app);
        if (wins.length === 0) {
            this._launch(app, slot);
            return;
        }
        if (wins.length > 1 && this._picker) {
            this._cancelSlotHover(slot);
            if (this._picker.openAppId === e.id) {
                this._picker.hide(false);
            } else {
                this._showWindowPicker(slot, app, wins);
            }
            return;
        }
        const ts = global.get_current_time();
        const focus = global.display ? global.display.focus_window : null;
        try {
            if (focus && wins.indexOf(focus) !== -1 && !focus.minimized) {
                focus.minimize();
                return;
            }
            const sorted = wins.slice().sort((a, b) => (b.get_user_time() || 0) - (a.get_user_time() || 0));
            const target = sorted.find(w => !w.minimized) || sorted[0];
            if (target.minimized) {
                target.unminimize();
            }
            const ws = target.get_workspace ? target.get_workspace() : null;
            const active = global.workspace_manager.get_active_workspace();
            if (ws && active && ws !== active && !target.is_on_all_workspaces()) {
                ws.activate_with_focus(target, ts);
            } else {
                target.activate(ts);
            }
        } catch (err) {
            logErr(err, 'activate');
        }
    }

    _hopUntilWindow(slot) {
        const id = slot.entry.id;
        const app = slot.entry.app;
        const start = this._appWindows(app).length;
        const t0 = GLib.get_monotonic_time();
        this._stopHop(id);
        const hop = (s) => {
            try {
                FX.hop(s.inner, G.hopUp * this._sf);
            } catch (e) {
                logErr(e, 'hop');
            }
        };
        hop(slot);
        const tid = this._timeout(HOP_EVERY_MS, () => {
            const s = this._slots.get(id);
            if (!s || this._appWindows(app).length > start || GLib.get_monotonic_time() - t0 > HOP_MAX_US) {
                this._hops.delete(id);
                return false;
            }
            hop(s);
            return true;
        });
        this._hops.set(id, tid);
    }

    _stopHop(id) {
        if (!id || !this._hops.has(id)) {
            return;
        }
        this._clear(this._hops.get(id));
        this._hops.delete(id);
    }

    // Hop a pinned/running app (used when the Start panel launches it).
    hopApp(app) {
        try {
            const id = app && app.get_id ? app.get_id() : null;
            const slot = id ? this._slots.get(id) : null;
            if (slot) {
                this._hopUntilWindow(slot);
            }
        } catch (e) {
            logErr(e, 'hopApp');
        }
    }

    // ------------------------------------------------------------------ pill
    _buildPill() {
        const isl = this._makeIsland('pill', G.pillH);
        isl.wrap.clip_to_allocation = true;
        this._swapPill('idle', 'idle', { now: new Date() }, false);
    }

    _pillStateOf(vm) {
        const state = L.pickPillState({
            toast: vm.toast || null,
            volumeFlash: Boolean(vm.volumeFlash),
            timerRunning: Boolean(vm.timerRunning),
        });
        const key = state === 'toast' ? `toast:${vm.toast.id}` : state;
        return { state, key };
    }

    _updatePill(vm) {
        const { state, key } = this._pillStateOf(vm);
        if (!this._pillPart || this._pillPart.key !== key) {
            this._swapPill(state, key, vm, true);
        } else {
            try {
                this._pillPart.update(vm);
            } catch (e) {
                logErr(e, 'pill update');
            }
        }
    }

    _swapPill(state, key, vm, animate) {
        const isl = this.islands.pill;
        const old = this._pillPart;
        let part;
        try {
            part = this._buildPillPart(state);
        } catch (e) {
            logErr(e, `pill ${state}`);
            part = this._buildPillPart('idle');
            state = 'idle';
        }
        part.key = key;
        part.state = state;
        isl.wrap.add_child(part.box);
        try {
            part.update(vm);
        } catch (e) {
            logErr(e, 'pill first update');
        }
        this._pillPart = part;
        this.pillState = state;
        if (old) {
            let faded = false;
            if (animate) {
                try {
                    part.box.opacity = 0;
                    M.fadeTo(old.box, 0, M.Motion.contentOut, { onDone: () => old.destroy() });
                    M.fadeTo(part.box, 255, M.Motion.contentIn, { delay: 40 });
                    faded = true;
                } catch (_e) {
                    faded = false;
                }
                try {
                    FX.orb(isl.glass.actor, this._pal.accent);
                } catch (_e) {
                    // Decorative only.
                }
            }
            if (!faded) {
                part.box.opacity = 255;
                old.destroy();
            }
        }
    }

    _buildPillPart(state) {
        switch (state) {
        case 'volume': return this._pillVolume();
        case 'timer': return this._pillTimer();
        case 'toast': return this._pillToast();
        default: return this._pillIdle();
        }
    }

    _partBase(f, extra = {}) {
        const part = Object.assign({
            box: f.box,
            update: () => {},
            cleanup: () => {},
            destroyed: false,
        }, extra);
        part.destroy = () => {
            if (part.destroyed) {
                return;
            }
            part.destroyed = true;
            try {
                part.cleanup();
            } catch (_e) {
                // Ignore.
            }
            try {
                part.box.destroy();
            } catch (_e) {
                // Already gone.
            }
        };
        return part;
    }

    _pillIdle() {
        const f = this._flow();
        f.gap((G.pillH - 18) / 2);
        const house = f.add(this._area(18, 18, (cr, w, h) => Glyphs.paint('home', cr, w, h, this._pal.text)));
        house.name = 'smooth-pro-home-glyph';
        f.gap((G.pillH - 18) / 2);
        return this._partBase(f);
    }

    _textColumn(titleSize, bodySize, titleRole = 'text', bodyRole = 'dim') {
        const col = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER });
        const title = this._label('', titleSize, 600, titleRole, { ellipsize: true });
        const body = this._label('', bodySize, 400, bodyRole, { ellipsize: true });
        col.add_child(title);
        col.add_child(body);
        const fit = (min, max) => {
            title.set_width(-1);
            body.set_width(-1);
            const [, tw] = title.get_preferred_width(-1);
            const [, bw] = body.visible ? body.get_preferred_width(-1) : [0, 0];
            const w = Math.round(Math.max(min * this._sf, Math.min(max * this._sf, Math.ceil(Math.max(tw, bw)) + 2)));
            title.set_width(w);
            body.set_width(w);
        };
        return { col, title, body, fit };
    }

    _pillVolume() {
        const f = this._flow();
        f.gap(16);
        const icon = f.add(this._icon('audio-volume-high-symbolic', 16, 'text'));
        f.gap(12);
        const vol = { v: -1 };
        this._animObjs.add(vol);
        const slider = f.add(this._area(130, 6, (cr, w, h) => {
            const v = Math.max(0, Math.min(1, vol.v));
            src(cr, rgbaOf(this._pal.track));
            roundRect(cr, 0, 0, w, h, h / 2);
            cr.fill();
            if (v > 0) {
                src(cr, rgbaOf(this._pal.accent));
                roundRect(cr, 0, 0, Math.max(h, w * v), h, h / 2);
                cr.fill();
            }
        }));
        f.gap(12);
        const label = f.add(this._label('0%', 13, 600, 'text'));
        f.gap(16);
        let sized = false;
        return this._partBase(f, {
            update: (vm) => {
                if (!sized) {
                    this._sized(label, '100%', 0);
                    sized = true;
                }
                const sys = vm.sys || {};
                const v = sys.muted ? 0 : Math.max(0, Math.min(1, Number(sys.volume) || 0));
                icon.icon_name = volumeIconName(v, Boolean(sys.muted));
                label.text = `${Math.round(v * 100)}%`;
                if (vol.v < 0) {
                    vol.v = v;
                    slider.queue_repaint();
                } else {
                    try {
                        M.springTo(vol, 'v', v, M.Motion.follow, { onUpdate: () => slider.queue_repaint() });
                    } catch (_e) {
                        vol.v = v;
                        slider.queue_repaint();
                    }
                }
            },
            cleanup: () => {
                try {
                    M.cancel(vol);
                } catch (_e) {
                    // Ignore.
                }
                this._animObjs.delete(vol);
            },
        });
    }

    _pillTimer() {
        const f = this._flow();
        f.gap(10);
        let frac = 1;
        const ring = f.add(this._area(28, 28, (cr, w, h) => {
            paintRing(cr, w / 2, h / 2, 12, 3, frac, rgbaOf(this._pal.accent), rgbaOf(this._pal.track));
            paintAlarm(cr, w / 2, h / 2, 11, rgbaOf(this._pal.dim));
        }));
        f.gap(10);
        const label = f.add(this._label('00:00', 15, 600, 'accent'));
        f.gap(8);
        const kind = f.add(this._label('Hẹn giờ', 12.5, 400, 'dim'));
        f.gap(18);
        let sizedFor = -1;
        return this._partBase(f, {
            update: (vm) => {
                const rem = Math.max(0, Number(vm.timerRemainingSec) || 0);
                const total = Math.max(1, Number(vm.timerTotalSec) || rem || 1);
                if (sizedFor !== total) {
                    this._sized(label, total >= 3600 ? '88:88:88' : '88:88');
                    sizedFor = total;
                }
                label.text = total >= 3600
                    ? `${Math.floor(rem / 3600)}:${L.formatTime(rem % 3600)}`
                    : L.formatTime(rem);
                kind.text = vm.timerFocus ? 'Tập trung' : 'Hẹn giờ';
                frac = rem / total;
                ring.queue_repaint();
            },
        });
    }

    _pillToast() {
        const sf = this._sf;
        const f = this._flow();
        f.gap(10);
        const iconBin = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            width: Math.round(28 * sf),
            height: Math.round(28 * sf),
            y_align: Clutter.ActorAlign.CENTER,
        });
        const bell = this._area(28, 28, (cr, w, h) => {
            src(cr, rgbaOf(this._pal.well));
            cr.arc(w / 2, h / 2, 13, 0, Math.PI * 2);
            cr.fill();
            paintBell(cr, w / 2, h / 2, 15, rgbaOf(this._pal.dim));
        });
        iconBin.add_child(bell);
        f.add(iconBin);
        f.gap(10);
        const t = this._textColumn(12.5, 11.5);
        f.add(t.col);
        f.gap(6);
        const close = new St.Button({
            reactive: true,
            can_focus: false,
            track_hover: true,
            width: Math.round(26 * sf),
            height: Math.round(26 * sf),
            x_align: St.Align.MIDDLE,
            y_align: St.Align.MIDDLE,
        });
        close.set_y_align(Clutter.ActorAlign.CENTER);
        const x = this._icon('window-close-symbolic', 12, 'dim');
        close.set_child(x);
        this._custom(close, (p) => close.set_style(close.hover
            ? `background-color: ${cssOf(p.track)}; border-radius: 13px;`
            : 'background-color: transparent; border-radius: 13px;'));
        close.connect('notify::hover', () => {
            const e = this._styled.get(close);
            if (e) {
                this._restyle(e);
            }
        });
        let toastId = null;
        close.connect('clicked', () => this._soon(() => this._onDismissToast && this._onDismissToast(toastId)));
        f.add(close);
        f.gap(8);
        let shownIcon = null;
        return this._partBase(f, {
            update: (vm) => {
                const n = vm.toast || {};
                toastId = n.id;
                const title = L.compactText(n.title || n.app || 'Thông báo', 64);
                const body = L.compactText(n.body || n.app || '', 64);
                if (t.title.text !== title || t.body.text !== body) {
                    t.title.text = title;
                    t.body.text = body;
                    t.body.visible = body.length > 0;
                    t.fit(112, 230);
                }
                const key = n.gicon || n.iconName || null;
                if (key !== shownIcon) {
                    shownIcon = key;
                    for (const c of iconBin.get_children()) {
                        if (c !== bell) {
                            c.destroy();
                        }
                    }
                    if (key) {
                        const ic = new St.Icon({ icon_size: 22, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER });
                        if (n.gicon) {
                            ic.gicon = n.gicon;
                        } else {
                            ic.icon_name = n.iconName;
                        }
                        this._register(ic, { kind: 'icon', role: 'text' });
                        iconBin.add_child(ic);
                        bell.hide();
                    } else {
                        bell.show();
                    }
                }
            },
        });
    }

    // ------------------------------------------------------------------ layout
    _naturalWidth(name) {
        const isl = this.islands[name];
        if (!isl || !this._isShown(isl)) {
            return 0;
        }
        const box = name === 'pill' ? (this._pillPart && this._pillPart.box) : isl.box;
        if (!box) {
            return isl.h;
        }
        return Math.max(isl.h, Math.ceil(box.get_preferred_width(-1)[1]));
    }

    _isShown(isl) {
        return isl.shown && !this._dropped.has(isl.name);
    }

    // What fits: fewer apps first, then without network, RAM, CPU (spec §1).
    _fit(width, gap) {
        const slot = Math.round(G.slot * this._sf);
        const sum = names => names.reduce((s, n) => {
            const w = this._naturalWidth(n);
            return s + (w ? w + gap : 0);
        }, 0);
        const drops = [[], ['net'], ['net', 'ram'], ['net', 'ram', 'cpu']];
        for (const drop of drops) {
            this._dropped = new Set(drop);
            const free = width - sum(['pill'].concat(RIGHT)) - this._S(G.groupGap + 2 * G.appsPad) - slot;
            this._appLimit = Math.min(G.maxApps, Math.floor(free / slot));
            if (this._appLimit >= G.minApps) {
                break;
            }
        }
        this._appLimit = Math.max(1, this._appLimit);
    }

    _layout(spring) {
        if (this._destroyed || !this.islands.status) {
            return;
        }
        const m = this._monitor();
        const sf = this._sf;
        const gap = Math.round(G.gap * sf);
        const side = Math.round(G.side * sf);
        const had = this._appLimit;
        this._fit(m.width - 2 * side, gap);
        if (this._appLimit < this._slots.size || (this._appLimit > had && had <= this._slots.size)) {
            this._queueRefreshApps();
        }
        this._rowCy = m.y + m.height - Math.round((G.bottom + G.islandH / 2) * sf);
        let x = m.x + side;
        for (const n of LEFT) {
            const w = this._naturalWidth(n);
            this._place(this.islands[n], x, w, spring);
            x += w + gap;
        }
        const leftEnd = x;
        x = m.x + m.width - side;
        for (const n of RIGHT.slice().reverse()) {
            const w = this._naturalWidth(n);
            this._place(this.islands[n], x - w, w, spring);
            x -= w ? w + gap : 0;
        }
        const ph = Math.round(G.pillH * sf);
        this._row = { x: m.x + side, y: this._rowCy - ph / 2, w: m.width - 2 * side, h: ph };
        this._groups = { leftEnd, rightStart: x };
    }

    _place(isl, x, w, spring) {
        const on = w > 0;
        const a = isl.glass.actor;
        const shape = { x, y: Math.round(this._rowCy - isl.h / 2), w: Math.max(on ? 0 : 1, w), h: isl.h, r: isl.h / 2 };
        const first = !isl.target;
        const was = isl.on;
        isl.on = on;
        if (sameShape(isl.target, shape) && was === on) {
            return;
        }
        isl.target = shape;
        if (!first && on && !was && this._visible) {
            a.translation_x = 0;
            a.translation_y = 0;
            a.set_scale(1, 1);
            a.show();
            M.fadeTo(a, 255, M.Motion.contentIn);
        }
        if (!on && was !== false) {
            if (first || !this._visible) {
                a.hide();
            } else {
                M.fadeTo(a, 0, M.Motion.contentIn, { onDone: () => !isl.on && isl.glass.actor && isl.glass.actor.hide() });
            }
        }
        isl.glass.setShape(shape, first ? null : spring);
    }

    // The place a panel opens from: always the height of a normal island, so all panels share one floor.
    getIslandRect(name) {
        const isl = this.islands[name === 'start' ? 'apps' : name];
        const s = isl && isl.target;
        const h = this._S(G.islandH);
        const m = this._monitor();
        if (!s) {
            return { x: m.x + m.width / 2 - 60, y: m.y + m.height - this._S(G.bottom) - h, w: 120, h };
        }
        const w = name === 'start' ? this._S(G.appsPad + G.slot) : s.w;
        return { x: s.x, y: Math.round(this._rowCy - h / 2), w, h };
    }

    // Is this a spot of the bar that opens panels itself? (a press there must not count as "outside")
    // Goes by what is on screen right now: islands may still be on their way.
    opensPanelAt(x, y) {
        return ISLANDS.some(n => {
            const isl = this.islands[n];
            if (!isl || !isl.on) {
                return false;
            }
            const s = isl.glass.shape;
            const w = n === 'apps' ? this._S(G.appsPad + G.slot) : s.w;
            return x >= s.x && x < s.x + w && y >= s.y - 3 && y < s.y + s.h + 3;
        });
    }

    getRowRect() {
        return this._row ? Object.assign({}, this._row) : null;
    }

    // ------------------------------------------------------------------ data
    update(vm) {
        if (this._destroyed || !vm) {
            return;
        }
        this._vm = vm;
        this._updateRight(vm);

        // Pill
        this._updatePill(vm);

        this._layout(M.Motion.panel);
    }

    // ------------------------------------------------------------------ palette / backdrop
    setPalette(p) {
        if (this._destroyed || !p) {
            return;
        }
        this._pal = p;
        for (const n of ISLANDS) {
            try {
                this.islands[n].glass.setPalette(p);
            } catch (e) {
                logErr(e, 'glass palette');
            }
        }
        for (const e of this._styled.values()) {
            this._restyle(e);
        }
        for (const a of this._areas) {
            a.queue_repaint();
        }
        for (const slot of this._slots.values()) {
            slot._styledFor = p;
            this._styleIndicator(slot);
            this._styleBadge(slot);
        }
        this._tip.setPalette(p);
        if (this._picker) {
            this._picker.setPalette(p);
        }
    }

    setBackdrop(info) {
        if (this._destroyed) {
            return;
        }
        this._backdrop = info;
        for (const n of ISLANDS) {
            try {
                this.islands[n].glass.setBackdrop(info);
            } catch (e) {
                logErr(e, 'glass backdrop');
            }
        }
        if (this._picker) {
            this._picker.setBackdrop(info);
        }
    }

    // ------------------------------------------------------------------ emerge / retreat
    _waveItems() {
        return ISLANDS.filter(n => this.islands[n].on).map((n) => {
            const isl = this.islands[n];
            const s = isl.target || isl.glass.shape || { x: 0, y: 0, w: 0, h: 0 };
            return { actor: isl.glass.actor, rect: { x: s.x, y: s.y, w: s.w, h: s.h } };
        });
    }

    emerge(pointerX) {
        if (this._destroyed) {
            return 0;
        }
        this._hideId = this._clear(this._hideId);
        this._visible = true;
        const items = this._waveItems();
        for (const it of items) {
            it.actor.show();
        }
        const px = Number.isFinite(pointerX) ? pointerX : this._centreX();
        let total = 0;
        try {
            total = FX.emergeWave(items, px, this._S(STRIP + 20), true) || 0;
        } catch (e) {
            logErr(e, 'emerge');
            for (const it of items) {
                it.actor.translation_y = 0;
                it.actor.set_scale(1, 1);
                it.actor.opacity = 255;
            }
        }
        this._edgeHide();
        return total;
    }

    retreat(pointerX) {
        if (this._destroyed) {
            return 0;
        }
        this._visible = false;
        for (const isl of Object.values(this.islands)) {
            if (isl.hover) {
                this._hover(isl, false);
            }
        }
        const items = this._waveItems();
        const px = Number.isFinite(pointerX) ? pointerX : this._centreX();
        let total = 0;
        try {
            total = FX.emergeWave(items, px, this._S(STRIP + 20), false) || 0;
        } catch (e) {
            logErr(e, 'retreat');
        }
        this._hideId = this._clear(this._hideId);
        this._hideId = this._timeout(total + 40, () => {
            this._hideId = 0;
            if (!this._visible) {
                for (const it of items) {
                    it.actor.hide();
                }
            }
            return false;
        });
        this._edgeShow();
        return total;
    }

    // ------------------------------------------------------------------ auto-hide
    setAutohide(on) {
        on = Boolean(on);
        if (this._ahInit && on === this._autohide) {
            return;
        }
        this._ahInit = true;
        this._autohide = on;
        this._setStrut(!on);
        if (on) {
            this._startWatch();
            this._queueEvaluate();
        } else {
            this._stopWatch();
            this._summoned = false;
            this._leavePollId = this._clear(this._leavePollId);
            this._summonId = this._clear(this._summonId);
            this._edgeHide();
            if (!this._visible && this.islands.pill) {
                this.emerge(this._pointerX());
            }
        }
    }

    get autohide() {
        return this._autohide;
    }

    _startWatch() {
        const q = () => this._queueEvaluate();
        const d = global.display;
        this._on(d, 'grab-op-end', q, this._ahSignals);
        this._on(d, 'notify::focus-window', q, this._ahSignals);
        this._on(d, 'window-created', q, this._ahSignals);
        const wm = global.window_manager;
        for (const sig of ['map', 'minimize', 'unminimize', 'size-change', 'destroy', 'switch-workspace']) {
            this._on(wm, sig, q, this._ahSignals);
        }
        this._on(global.workspace_manager, 'active-workspace-changed', q, this._ahSignals);
        this._ahPollId = this._clear(this._ahPollId);
        this._ahPollId = this._timeout(2000, () => {
            this._evaluate();
            return this._autohide;
        });
    }

    _stopWatch() {
        this._disconnectAll(this._ahSignals);
        this._ahPollId = this._clear(this._ahPollId);
        this._evalIdleId = this._clear(this._evalIdleId);
    }

    _queueEvaluate() {
        if (this._destroyed || this._evalIdleId) {
            return;
        }
        this._evalIdleId = this._timeout(60, () => {
            this._evalIdleId = 0;
            this._evaluate();
            return false;
        });
    }

    // Called by the controller when a panel closes, so a hidden bar can go away again.
    reevaluate() {
        this._queueEvaluate();
    }

    _strip() {
        const m = this._monitor();
        const h = this._S(STRIP);
        return { x: m.x, y: m.y + m.height - h, w: m.width, h };
    }

    _windowsOverlap() {
        const strip = this._strip();
        const ws = global.workspace_manager.get_active_workspace();
        const primary = Main.layoutManager.primaryIndex;
        try {
            for (const wa of global.get_window_actors() || []) {
                const w = wa && wa.meta_window;
                if (!w || w.minimized) {
                    continue;
                }
                const type = w.get_window_type();
                if (type !== Meta.WindowType.NORMAL && type !== Meta.WindowType.DIALOG
                    && type !== Meta.WindowType.MODAL_DIALOG) {
                    continue;
                }
                if (w.get_monitor() !== primary) {
                    continue;
                }
                if (!w.is_on_all_workspaces() && w.get_workspace() !== ws) {
                    continue;
                }
                const r = w.get_frame_rect();
                if (L.rectsOverlap({ x: r.x, y: r.y, w: r.width, h: r.height }, strip)) {
                    return true;
                }
            }
        } catch (_e) {
            return false;
        }
        return false;
    }

    _evaluate() {
        if (this._destroyed || !this._autohide) {
            return;
        }
        const side = L.autohideSide({
            autohide: true,
            overlap: this._windowsOverlap(),
            summoned: this._summoned,
            panelOpen: this._isPanelOpen(),
        });
        if (side === 'hidden' && this._visible) {
            this.retreat(this._pointerX());
        } else if (side === 'shown' && !this._visible) {
            this.emerge(this._pointerX());
        }
    }

    _ensureEdge() {
        if (this._edge) {
            return;
        }
        this._edge = new St.Widget({ name: 'smooth-pro-edge', reactive: true });
        Main.layoutManager.addChrome(this._edge, {
            affectsInputRegion: true,
            affectsStruts: false,
            visibleInFullscreen: false,
        });
        this._positionEdge();
        this._edge.connect('enter-event', () => {
            if (!this._autohide || this._visible) {
                return Clutter.EVENT_PROPAGATE;
            }
            this._summoned = true;
            this._summonId = this._clear(this._summonId);
            this._summonId = this._timeout(30, () => {
                this._summonId = 0;
                this.emerge(this._pointerX());
                this._startLeavePoll();
                return false;
            });
            return Clutter.EVENT_PROPAGATE;
        });
        this._edge.hide();
    }

    _positionEdge() {
        if (!this._edge) {
            return;
        }
        const m = this._monitor();
        const h = Math.max(2, this._S(2));
        this._edge.set_position(m.x, m.y + m.height - h);
        this._edge.set_size(m.width, h);
    }

    _edgeShow() {
        if (!this._autohide) {
            return;
        }
        this._ensureEdge();
        this._positionEdge();
        this._edge.show();
    }

    _edgeHide() {
        if (this._edge) {
            this._edge.hide();
        }
    }

    _startLeavePoll() {
        this._leavePollId = this._clear(this._leavePollId);
        this._leavePollId = this._timeout(120, () => {
            if (!this._summoned) {
                this._leavePollId = 0;
                return false;
            }
            const [px, py] = global.get_pointer();
            if (L.pointerLeftBar(px, py, this._row, 80 * this._sf) && !this._isPanelOpen()) {
                this._summoned = false;
                this._leavePollId = 0;
                this._evaluate();
                return false;
            }
            return true;
        });
    }

    // ------------------------------------------------------------------ signals / rebuild
    _connect() {
        this._on(Main.layoutManager, 'monitors-changed', () => {
            this._positionStrut();
            this._positionEdge();
            this._layout(null);
        });
        try {
            this._on(St.ThemeContext.get_for_stage(global.stage), 'notify::scale-factor', () => {
                this._idle(() => this._rebuild());
            });
        } catch (_e) {
            // Older St without the property: no live rescale.
        }
        this._on(global.display, 'in-fullscreen-changed', () => {
            let fs = false;
            try {
                fs = global.display.get_monitor_in_fullscreen(Main.layoutManager.primaryIndex);
            } catch (_e) {
                fs = false;
            }
            if (this._wasFullscreen && !fs && this._visible) {
                this.emerge(this._pointerX());
            }
            this._wasFullscreen = fs;
        });
        const q = () => this._queueRefreshApps();
        this._on(AppFavorites.getAppFavorites(), 'changed', q);
        const tracker = Cinnamon.WindowTracker.get_default();
        this._on(tracker, 'tracked-windows-changed', q);
        this._on(tracker, 'notify::focus-app', q);
        this._on(global.display, 'notify::focus-window', q);
        this._on(global.workspace_manager, 'active-workspace-changed', q);
        this._on(global.window_manager, 'minimize', q);
        this._on(global.window_manager, 'unminimize', q);
    }

    _teardownIslands() {
        if (this._pillPart) {
            this._pillPart.destroy();
            this._pillPart = null;
        }
        for (const slot of this._slots.values()) {
            this._dropSlot(slot);
        }
        this._slots.clear();
        for (const obj of this._animObjs) {
            try {
                M.cancel(obj);
            } catch (_e) {
                // Ignore.
            }
        }
        this._animObjs.clear();
        if (this._lens) {
            try {
                this._lens.destroy();
            } catch (_e) {
                // Ignore.
            }
            this._lens = null;
        }
        for (const n of Object.keys(this.islands)) {
            const isl = this.islands[n];
            const a = isl.glass.actor;
            try {
                M.cancel(a);
            } catch (_e) {
                // Ignore.
            }
            try {
                Main.layoutManager.removeChrome(a);
            } catch (_e) {
                // Not tracked.
            }
            try {
                isl.glass.destroy();
            } catch (_e) {
                // Already gone.
            }
        }
        this.islands = {};
        this._appsRow = null;
        this._startSlot = null;
    }

    _rebuild() {
        if (this._destroyed) {
            return;
        }
        const sf = scaleFactor();
        if (sf === this._sf && this.islands.pill) {
            return;
        }
        this._teardownIslands();
        this._sf = sf;
        this._positionStrut();
        this._positionEdge();
        this._build();
        if (this._vm) {
            this.update(this._vm);
        }
        if (this._visible || !this._autohide) {
            this.emerge(this._centreX());
        }
    }

    destroy() {
        if (this._destroyed) {
            return;
        }
        this._destroyed = true;
        this._tip.destroy();
        if (this._picker) {
            try {
                this._picker.destroy();
            } catch (_e) {
                // Already gone.
            }
            this._picker = null;
        }
        for (const id of this._sources) {
            try {
                GLib.source_remove(id);
            } catch (_e) {
                // Ignore.
            }
        }
        this._sources.clear();
        this._hops.clear();
        this._disconnectAll(this._ahSignals);
        this._disconnectAll(this._signals);
        this._teardownIslands();
        for (const a of [this._edge, this.actor]) {
            if (!a) {
                continue;
            }
            try {
                Main.layoutManager.removeChrome(a);
            } catch (_e) {
                // Ignore.
            }
            try {
                a.destroy();
            } catch (_e) {
                // Ignore.
            }
        }
        this._edge = null;
        this.actor = null;
        this._styled.clear();
        this._areas.clear();
        this._onIslandClick = null;
        this._onIslandHover = null;
        this._onPillScroll = null;
        this._onDismissToast = null;
        this._isPanelOpenFn = null;
        this._onAppAction = null;
        this._actions = {};
    }
}

Object.assign(SmoothBar.prototype, require('./barparts'));

module.exports = { SmoothBar, BAR_GEOMETRY: G, BAR_STRIP: STRIP };
