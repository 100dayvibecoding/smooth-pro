'use strict';
// PanelHost: every panel lives in ONE glass. Opened from nothing it fades in at its final place; when
// another panel is asked for, the same glass springs to the new rect with its bottom edge fixed and the
// contents swap inside it; closing fades it out. Clicked panels are modal (Escape / a press outside
// close them), hovered ones are not.

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Cinnamon = imports.gi.Cinnamon;
const Main = imports.ui.main;
const AppFavorites = imports.ui.appFavorites;
const { Glass } = require('./glass');
const M = require('./motion');
const { Kit, have, dropDeferred } = require('./views/kit');
const U = require('./views/util');
const { ProcSampler } = require('./procs');

const Motion = M.Motion;
const RADIUS = 18;
const GAP = 19;
const MARGIN = 8;
const HOVER_GRACE_MS = 250;
const TICK_MS = 1000;
const OPEN_MS = 100;
const CLOSE_MS = 80;
const SWAP_OUT_MS = 70;
const SWAP_IN_MS = 120;
const RISE = 10;
const TINT = 0.96;
const WARM_MS = 4000;
const NAMES = ['home', 'start', 'quick', 'cpu', 'ram', 'net', 'ai', 'media', 'tray', 'bluetooth'];
const POWER_BUS = 'org.cinnamon.SettingsDaemon.Power';
const POWER_PATH = '/org/cinnamon/SettingsDaemon/Power';
const SCREEN_IFACE = 'org.cinnamon.SettingsDaemon.Power.Screen';

function loadView(name) {
    switch (name) {
    case 'home': return require('./views/home').build;
    case 'start': return require('./views/start').build;
    case 'quick': return require('./views/quick').build;
    case 'ai': return require('./views/ai').build;
    case 'tray': return require('./views/tray').build;
    case 'bluetooth': return require('./views/bluetooth').build;
    default: return require('./views/popovers')[name];
    }
}

// Panels are nearly solid: text over a busy window must stay readable.
function panelPalette(p) {
    return p && { ...p, tintTop: { ...p.tintTop, a: TINT }, tintBottom: { ...p.tintBottom, a: TINT } };
}

function scaleFactor() {
    try {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
    } catch (_e) {
        return 1;
    }
}

class PanelHost {
    constructor({ palette, backdrop, store, sys, mpris, actions, opensPanelAt, onChange } = {}) {
        this._pal = palette;
        this._backdrop = backdrop || null;
        this.store = store || null;
        this.sys = sys || null;
        this.mpris = mpris || null;
        this._opensPanelAt = opensPanelAt || (() => false);
        this._onChange = onChange || (() => {});
        this._warmId = 0;
        this._warmSub = null;
        this.actions = Object.assign({
            setVolume: r => this.sys && this.sys.setVolume && this.sys.setVolume(r),
            toggleMute: () => this.sys && this.sys.toggleMute && this.sys.toggleMute(),
            playPause: () => this.mpris && this.mpris.playPause(),
            next: () => this.mpris && this.mpris.next(),
            prev: () => this.mpris && this.mpris.previous(),
            seek: r => this.mpris && this.mpris.seekToRatio(r),
        }, actions || {});
        this._vmExt = {};
        this._recs = new Set();
        this._cur = null;
        this._tickId = 0;
        this._capId = 0;
        this._procs = null;
        this._apps = null;
        this._recent = [];
        this._bright = undefined; // undefined = unknown, null = none
        this._brightWaiters = [];
        this._cancellable = new Gio.Cancellable();
        this._destroyed = false;
        this.homeTab = 'todo';
        this.artTints = new Map();
        this._appSys = Cinnamon.AppSystem.get_default();
        this._appSysId = this._appSys.connect('installed-changed', () => {
            this._apps = null;
            try {
                require('./views/popovers').resetAppCache();
            } catch (_e) {
                // not loaded yet
            }
        });
        this._readRecent();
        this.warm();
    }

    // ---------- public API

    open(name, anchorRect, { hover = false } = {}) {
        if (this._destroyed || !NAMES.includes(name)) {
            return false;
        }
        const anchor = this._normAnchor(anchorRect);
        const cur = this._cur;
        if (cur && cur.name === name) {
            if (cur.hover && !hover) {
                this._promote(cur);
            }
            cur.lastInside = GLib.get_monotonic_time();
            return true;
        }
        if (cur && hover && !cur.hover && this._typing(cur)) {
            return false; // never take a panel away from someone writing in it
        }
        try {
            if (cur) {
                this._swap(cur, name, anchor, hover);
            } else {
                this._cur = this._create(name, anchor, hover);
            }
        } catch (e) {
            global.logError(`smooth-pro: panel ${name} failed: ${e.message}\n${e.stack}`);
            if (this._cur) {
                this._retire(this._cur, true);
            }
            return false;
        }
        this._onChange(name);
        return true;
    }

    _typing(rec) {
        const f = global.stage.get_key_focus();
        return Boolean(f && f.get_text && f.get_text() && rec.glass.actor.contains(f));
    }

    close(name, { immediate = false } = {}) {
        const rec = this._cur;
        if (!rec || (name && rec.name !== name)) {
            return;
        }
        this._retire(rec, immediate);
    }

    toggle(name, anchorRect) {
        if (this._cur && this._cur.name === name && !this._cur.hover) {
            this.close(name);
            return false;
        }
        return this.open(name, anchorRect);
    }

    isOpen(name) {
        const rec = this._cur;
        return !!rec && !rec.closing && (!name || rec.name === name);
    }

    hoverLeft(name) {
        const rec = this._cur;
        if (rec && rec.hover && !rec.closing && (!name || rec.name === name)) {
            rec.leftAt = GLib.get_monotonic_time();
            this._watchHover(rec);
        }
    }

    refresh(vm) {
        if (vm && typeof vm === 'object') {
            Object.assign(this._vmExt, vm);
        }
        this._refreshCurrent();
    }

    setPalette(p) {
        this._pal = p;
        for (const rec of this._recs) {
            try {
                rec.glass.setPalette(panelPalette(p));
            } catch (e) {
                global.logError(e);
            }
        }
        const rec = this._cur;
        if (rec && !rec.closing) {
            this._rebuild(rec);
        }
    }

    setBackdrop(info) {
        this._backdrop = info;
        for (const rec of this._recs) {
            try {
                rec.glass.setBackdrop(info);
            } catch (e) {
                global.logError(e);
            }
        }
    }

    destroy() {
        if (this._destroyed) {
            return;
        }
        this._destroyed = true;
        this._onChange = () => {};
        dropDeferred();
        if (this._warmId) {
            GLib.Source.remove(this._warmId);
            this._warmId = 0;
        }
        for (const rec of Array.from(this._recs)) {
            this._destroyRec(rec);
        }
        this._cur = null;
        this._stopTick();
        this._disconnectCapture();
        this._cancellable.cancel();
        if (this._procs) {
            this._procs.destroy();
            this._procs = null;
        }
        if (this._appSysId) {
            this._appSys.disconnect(this._appSysId);
            this._appSysId = 0;
        }
        this._brightWaiters = [];
    }

    // ---------- services for views

    vm() {
        const ext = this._vmExt;
        return {
            ...ext,
            sys: ext.sys || (this.sys ? this.sys.data : {}),
            player: ext.player || null,
            mediaPos: ext.mediaPos || 0,
            timer: this._timer(ext),
        };
    }

    _timer(ext) {
        if (ext.timer && typeof ext.timer === 'object') {
            const t = ext.timer;
            return {
                running: !!(t.running ?? (t.remainingSec > 0)),
                remainingSec: Number(t.remainingSec) || 0,
                totalSec: Number(t.totalSec) || Number(t.remainingSec) || 1,
                focus: !!t.focus,
            };
        }
        if (ext.timerRunning !== undefined) {
            return { running: !!ext.timerRunning, remainingSec: ext.timerRemainingSec || 0, totalSec: ext.timerTotalSec || ext.timerRemainingSec || 1, focus: !!ext.timerFocus };
        }
        return { running: false, remainingSec: 0, totalSec: 1, focus: false };
    }

    relayout(view) {
        for (const rec of this._recs) {
            if (rec.view === view && !rec.closing) {
                const old = rec.final;
                const f = this._measure(rec);
                if (!old || f.w !== old.w || f.h !== old.h || f.x !== old.x || f.y !== old.y) {
                    rec.glass.setShape(this._shape(f), Motion.follow);
                }
                return;
            }
        }
    }

    // Have a fresh list of busy processes ready before the CPU or RAM panel opens.
    warm() {
        if (this._destroyed || this._warmId) {
            return;
        }
        const sampler = this.procs();
        const sub = sampler.subscribe(() => {});
        this._warmId = GLib.timeout_add(GLib.PRIORITY_LOW, WARM_MS, () => {
            this._warmId = 0;
            sampler.unsubscribe(sub);
            return GLib.SOURCE_REMOVE;
        });
    }

    procs() {
        if (!this._procs) {
            this._procs = new ProcSampler();
        }
        return this._procs;
    }

    apps() {
        if (this._apps) {
            return this._apps;
        }
        const seen = new Set();
        const out = [];
        for (const info of Gio.AppInfo.get_all()) {
            try {
                if (!info.should_show()) {
                    continue;
                }
                const id = info.get_id();
                if (!id || seen.has(id)) {
                    continue;
                }
                seen.add(id);
                const app = this._appSys.lookup_app(id);
                if (!app) {
                    continue;
                }
                out.push({ id, name: app.get_name() || info.get_name() || id, description: info.get_description() || '', app });
            } catch (_e) {
                // broken desktop file
            }
        }
        out.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
        this._apps = out;
        return out;
    }

    pinnedApps() {
        try {
            return AppFavorites.getAppFavorites().getFavorites()
                .filter(Boolean)
                .map(app => ({ id: app.get_id(), name: app.get_name(), description: '', app }));
        } catch (e) {
            global.logError(e);
            return [];
        }
    }

    recentFiles() {
        const now = this._recent;
        this._readRecent();
        return now;
    }

    _readRecent() {
        const path = GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
        const file = Gio.File.new_for_path(path);
        file.load_contents_async(this._cancellable, (f, res) => {
            if (this._destroyed) {
                return;
            }
            try {
                const [ok, bytes] = f.load_contents_finish(res);
                if (ok) {
                    this._recent = U.parseRecentXbel(new TextDecoder('utf-8').decode(bytes), 6);
                }
            } catch (_e) {
                this._recent = []; // no recent files yet
            }
        });
    }

    // cb(info|null), info = {value, set(r, end)}; resolves once, then cached kind
    brightness(cb) {
        if (this._bright === null) {
            return;
        }
        this._brightWaiters.push(cb);
        if (this._brightWaiters.length > 1) {
            return;
        }
        const done = info => {
            const ws = this._brightWaiters;
            this._brightWaiters = [];
            if (this._destroyed) {
                return;
            }
            this._bright = info ? info.kind : null;
            for (const w of ws) {
                try {
                    w(info);
                } catch (e) {
                    global.logError(e);
                }
            }
        };
        if (this._bright === 'ctl') {
            this._brightCtl(done);
            return;
        }
        Gio.DBus.session.call(POWER_BUS, POWER_PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [SCREEN_IFACE, 'Brightness']), new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NONE, 800, this._cancellable, (conn, res) => {
                let v = -1;
                try {
                    v = conn.call_finish(res).recursiveUnpack()[0];
                } catch (_e) {
                    v = -1;
                }
                if (typeof v === 'number' && v >= 0) {
                    let last = 0;
                    done({
                        kind: 'csd',
                        value: v / 100,
                        set: (r, end) => {
                            const now = GLib.get_monotonic_time();
                            if (!end && now - last < 50000) {
                                return;
                            }
                            last = now;
                            Gio.DBus.session.call(POWER_BUS, POWER_PATH, 'org.freedesktop.DBus.Properties', 'Set',
                                new GLib.Variant('(ssv)', [SCREEN_IFACE, 'Brightness', new GLib.Variant('i', Math.round(r * 100))]),
                                null, Gio.DBusCallFlags.NONE, 800, null, null);
                        },
                    });
                } else {
                    this._brightCtl(done);
                }
            });
    }

    _brightCtl(done) {
        let hasDev = false;
        try {
            const en = Gio.File.new_for_path('/sys/class/backlight').enumerate_children('standard::name', 0, null);
            hasDev = !!en.next_file(null);
            en.close(null);
        } catch (_e) {
            hasDev = false;
        }
        if (!hasDev || !have('brightnessctl')) {
            done(null);
            return;
        }
        try {
            const p = Gio.Subprocess.new(['brightnessctl', '-m'], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            p.communicate_utf8_async(null, this._cancellable, (proc, res) => {
                let pct = -1;
                try {
                    const [, out] = proc.communicate_utf8_finish(res);
                    const m = /,(\d+)%,/.exec(out || '');
                    pct = m ? Number(m[1]) : -1;
                } catch (_e) {
                    pct = -1;
                }
                if (pct < 0) {
                    done(null);
                    return;
                }
                let last = 0;
                done({
                    kind: 'ctl',
                    value: pct / 100,
                    set: (r, end) => {
                        const now = GLib.get_monotonic_time();
                        if (!end && now - last < 80000) {
                            return;
                        }
                        last = now;
                        try {
                            Gio.Subprocess.new(['brightnessctl', '-q', 'set', `${Math.round(r * 100)}%`], Gio.SubprocessFlags.NONE);
                        } catch (e) {
                            global.logError(e);
                        }
                    },
                });
            });
        } catch (_e) {
            done(null);
        }
    }

    // ---------- internals

    _normAnchor(r) {
        const S = scaleFactor();
        if (r && Number.isFinite(r.x) && Number.isFinite(r.y)) {
            return { x: r.x, y: r.y, w: Math.max(1, r.w ?? r.width ?? 40 * S), h: Math.max(1, r.h ?? r.height ?? 40 * S) };
        }
        const m = Main.layoutManager.primaryMonitor;
        const h = 40 * S;
        return { x: m.x + m.width / 2 - 60 * S, y: m.y + m.height - 8 * S - h, w: 120 * S, h };
    }

    _monitor(anchor) {
        const lm = Main.layoutManager;
        const cx = anchor.x + anchor.w / 2;
        const cy = anchor.y + anchor.h / 2;
        return lm.monitors.find(m => cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height) || lm.primaryMonitor;
    }

    _shape(f) {
        return { x: f.x, y: f.y, w: f.w, h: f.h, r: RADIUS * scaleFactor() };
    }

    _ctx(rec) {
        const S = scaleFactor();
        return {
            kit: new Kit(this._pal, S),
            pal: this._pal,
            S,
            host: this,
            store: this.store,
            sys: this.sys,
            mpris: this.mpris,
            actions: this.actions,
            vm: () => this.vm(),
            rec,
        };
    }

    _newInner(below) {
        return new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: below ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
            reactive: true,
        });
    }

    _create(name, anchor, hover) {
        const glass = new Glass({ name: 'smooth-pro-panel', kind: 'panel', palette: panelPalette(this._pal), backdrop: this._backdrop, reactive: true });
        const a = glass.actor;
        a.opacity = 0;
        Main.layoutManager.addChrome(a, { affectsStruts: false, affectsInputRegion: true, visibleInFullscreen: false });
        const clip = new St.Widget({ layout_manager: new Clutter.BinLayout(), clip_to_allocation: true, x_expand: true, y_expand: true, reactive: false });
        glass.content.add_child(clip);
        const rec = { name, hover, anchor, glass, clip, inner: null, view: null, final: null, closing: false, modal: false, ghosts: new Set(), watchId: 0, lastInside: GLib.get_monotonic_time() };
        this._recs.add(rec);
        try {
            this._fill(rec, name);
        } catch (e) {
            this._destroyRec(rec);
            throw e;
        }
        glass.setShape(this._shape(rec.final), null);
        a.set_pivot_point(0.5, 1);
        if (!Motion.reduced) {
            a.translation_y = RISE * scaleFactor();
            a.set_scale(0.985, 0.985);
        }
        const out = [[1, 0, M.Ease.outCubic]];
        M.fadeTo(a, 255, OPEN_MS);
        M.keyframes(a, 'translation_y', out, OPEN_MS * 1.4);
        M.keyframes(a, 'scale_x', [[1, 1, M.Ease.outCubic]], OPEN_MS * 1.4);
        M.keyframes(a, 'scale_y', [[1, 1, M.Ease.outCubic]], OPEN_MS * 1.4);
        if (hover) {
            this._watchHover(rec);
        } else {
            this._grab(rec);
        }
        this._ensureTick();
        return rec;
    }

    // Build the view of `name` inside the record's glass and measure where the glass belongs.
    _fill(rec, name) {
        rec.inner = this._newInner(false);
        rec.clip.add_child(rec.inner);
        rec.view = null;
        rec.view = loadView(name)(this._ctx(rec));
        rec.view.actor.x_expand = true;
        rec.view.actor.y_expand = true;
        rec.inner.add_child(rec.view.actor);
        this._measure(rec);
    }

    _measure(rec) {
        const S = scaleFactor();
        const actor = rec.view.actor;
        const [, natW] = actor.get_preferred_width(-1);
        const [, natH] = actor.get_preferred_height(natW);
        const f = U.panelRect(rec.anchor, { w: Math.ceil(natW), h: Math.ceil(natH) }, this._monitor(rec.anchor), { gap: GAP * S, margin: MARGIN * S });
        rec.inner.set_size(f.w, f.h);
        rec.inner.y_align = f.below ? Clutter.ActorAlign.START : Clutter.ActorAlign.END;
        rec.final = f;
        return f;
    }

    // The same glass finds its new place while the contents change over inside it. Contents hang on the
    // bottom edge, so the upper rows are uncovered as the glass grows.
    _swap(rec, name, anchor, hover) {
        const old = { inner: rec.inner, view: rec.view };
        rec.ghosts.add(old);
        M.cancel(old.inner);
        old.inner.reactive = false;
        M.fadeTo(old.inner, 0, SWAP_OUT_MS, {
            onDone: () => {
                if (!rec.ghosts.has(old)) {
                    return;
                }
                rec.ghosts.delete(old);
                this._destroyView(old.view);
                old.inner.destroy();
            },
        });
        rec.name = name;
        rec.anchor = anchor;
        rec.lastInside = GLib.get_monotonic_time();
        this._fill(rec, name);
        rec.inner.opacity = 0;
        rec.glass.setShape(this._shape(rec.final), Motion.follow);
        M.fadeTo(rec.inner, 255, SWAP_IN_MS, { delay: 40 });
        if (hover && !rec.hover) {
            rec.hover = true;
            this._release(rec);
            this._watchHover(rec);
        } else if (!hover && rec.hover) {
            this._promote(rec);
        } else if (!hover) {
            this._focus(rec);
        }
    }

    _rebuild(rec) {
        const old = { inner: rec.inner, view: rec.view };
        M.cancel(old.inner);
        this._fill(rec, rec.name);
        this._destroyView(old.view);
        old.inner.destroy();
        rec.glass.setShape(this._shape(rec.final), Motion.follow);
        if (!rec.hover) {
            this._focus(rec);
        }
    }

    _destroyView(view) {
        if (!view) {
            return;
        }
        try {
            view.destroy();
        } catch (e) {
            global.logError(e);
        }
    }

    _promote(rec) {
        rec.hover = false;
        this._stopWatch(rec);
        this._grab(rec);
    }

    _focus(rec) {
        const fa = rec.view && rec.view.focusActor;
        try {
            global.stage.set_key_focus(fa ? (fa.clutter_text || fa) : rec.inner);
        } catch (e) {
            global.logError(e);
        }
    }

    _grab(rec) {
        try {
            rec.modal = !!Main.pushModal(rec.glass.actor);
        } catch (e) {
            rec.modal = false;
            global.logError(e);
        }
        if (!this._capId) {
            this._capId = global.stage.connect('captured-event', (_s, ev) => this._onCaptured(ev));
        }
        this._focus(rec);
    }

    _release(rec) {
        if (rec.modal) {
            rec.modal = false;
            try {
                Main.popModal(rec.glass.actor);
            } catch (e) {
                global.logError(e);
            }
        }
        if (!Array.from(this._recs).some(r => r.modal)) {
            this._disconnectCapture();
        }
    }

    _disconnectCapture() {
        if (this._capId) {
            global.stage.disconnect(this._capId);
            this._capId = 0;
        }
    }

    _onCaptured(ev) {
        const rec = this._cur;
        if (!rec || rec.hover || rec.closing) {
            return Clutter.EVENT_PROPAGATE;
        }
        const t = ev.type();
        if (t === Clutter.EventType.KEY_PRESS && ev.get_key_symbol() === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if (t === Clutter.EventType.BUTTON_PRESS || t === Clutter.EventType.TOUCH_BEGIN) {
            const [x, y] = ev.get_coords();
            if (!U.pointIn(rec.final, x, y) && !this._opensPanelAt(x, y)) {
                this.close();
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _watchHover(rec) {
        if (rec.watchId || rec.closing) {
            return;
        }
        rec.watchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            if (rec.closing || !rec.hover) {
                rec.watchId = 0;
                return GLib.SOURCE_REMOVE;
            }
            const [x, y] = global.get_pointer();
            const now = GLib.get_monotonic_time();
            if (U.inHoverZone(rec.final, rec.anchor, x, y, 4 * scaleFactor())) {
                rec.lastInside = now;
                rec.leftAt = 0;
            } else if (now - rec.lastInside > HOVER_GRACE_MS * 1000) {
                rec.watchId = 0;
                this._retire(rec);
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopWatch(rec) {
        if (rec.watchId) {
            GLib.Source.remove(rec.watchId);
            rec.watchId = 0;
        }
    }

    _retire(rec, immediate = false) {
        if (this._cur === rec) {
            this._cur = null;
            this._onChange(null);
        }
        if (rec.closing) {
            if (immediate) {
                this._destroyRec(rec);
            }
            return;
        }
        rec.closing = true;
        this._release(rec);
        this._stopWatch(rec);
        if (immediate) {
            this._destroyRec(rec);
            return;
        }
        const a = rec.glass.actor;
        a.reactive = false;
        rec.inner.reactive = false;
        M.fadeTo(a, 0, CLOSE_MS, { onDone: () => this._destroyRec(rec) });
    }

    _destroyRec(rec) {
        if (rec.destroyed) {
            return;
        }
        rec.destroyed = true;
        rec.closing = true;
        if (this._cur === rec) {
            this._cur = null;
        }
        M.cancel(rec.glass.actor);
        this._stopWatch(rec);
        this._release(rec);
        for (const g of rec.ghosts) {
            M.cancel(g.inner);
            this._destroyView(g.view);
        }
        rec.ghosts.clear();
        if (rec.inner) {
            M.cancel(rec.inner);
        }
        this._destroyView(rec.view);
        rec.view = null;
        try {
            Main.layoutManager.removeChrome(rec.glass.actor);
        } catch (_e) {
            // not tracked
        }
        try {
            rec.glass.destroy();
        } catch (e) {
            global.logError(e);
        }
        this._recs.delete(rec);
        if (!this._recs.size) {
            this._stopTick();
        }
    }

    _refreshCurrent() {
        const rec = this._cur;
        if (!rec || rec.closing || !rec.view) {
            return;
        }
        try {
            rec.view.refresh(this.vm());
        } catch (e) {
            global.logError(e);
        }
    }

    _ensureTick() {
        if (this._tickId) {
            return;
        }
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
            if (this._destroyed || !this._recs.size) {
                this._tickId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._refreshCurrent();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTick() {
        if (this._tickId) {
            GLib.Source.remove(this._tickId);
            this._tickId = 0;
        }
    }
}

module.exports = { PanelHost };
