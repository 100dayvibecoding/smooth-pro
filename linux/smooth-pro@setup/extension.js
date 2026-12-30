'use strict';

// Smooth Pro for Cinnamon — controller. Wires the wallpaper backdrop + palette into the island bar, the
// panel host and Snap Layouts, and feeds them live data (system stats, MPRIS, timer, volume,
// notifications, AI limits, Bluetooth, tray). Everything it starts is stopped again in destroy().

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const Main = imports.ui.main;

const { StateStore } = require('./state');
const { SysInfo } = require('./sysinfo');
const { MprisWatcher } = require('./mpris');
const { SmoothBar } = require('./bar');
const { SnapLayouts } = require('./snap');
const Pal = require('./palette');
const { Backdrop } = require('./backdrop');
const { AiLimits } = require('./ailimits');
const { Bluetooth } = require('./bluetooth');
const { Tray } = require('./tray');
const { InputSource } = require('./inputsrc');
const { PowerProfile } = require('./power');
const U = require('./views/util');

const TIMER_TICK_MS = 250;
const MPRIS_POLL_MS = 5000;
const MAX_NOTES = 99;
const VOLUME_FLASH_MS = 2000;
const TOAST_MS = 5000;
const HOVER_DWELL_MS = 350;
const SWITCH_DWELL_MS = 120;
const FALLBACK_ACCENT = '#8b7bff';
const PANEL_NAMES = ['home', 'start', 'quick', 'cpu', 'ram', 'net', 'ai', 'media', 'tray', 'bluetooth'];
const ISLAND_TO_PANEL = { status: 'quick', pill: 'home' };
const PANEL_TO_ISLAND = { quick: 'status', bluetooth: 'status', home: 'pill' };

let controller = null;

function logErr(e, where) {
    try {
        global.logError(`smooth-pro${where ? ` (${where})` : ''}: ${e && e.message ? e.message : e}`);
        if (e && e.stack) {
            global.logError(e.stack);
        }
    } catch (_e) {
        // Never throw from logging.
    }
}

// Used until panels.js exists, so the bar still runs on its own.
class PanelStub {
    open() {}
    close() {}
    toggle() {}
    isOpen() {
        return false;
    }
    hoverLeft() {}
    refresh() {}
    setPalette() {}
    setBackdrop() {}
    destroy() {}
}

function loadPanelHost() {
    try {
        const mod = require('./panels');
        return mod && mod.PanelHost ? mod.PanelHost : null;
    } catch (e) {
        global.log(`smooth-pro: panels.js not available yet (${e && e.message ? e.message : e}), using stub`);
        return null;
    }
}

class SmoothProController {
    constructor() {
        this._destroyed = false;
        this._hiddenPanels = [];
        this._sources = new Set();

        this._state = null;
        this._sys = null;
        this._mpris = null;
        this._bar = null;
        this._panels = null;
        this._snap = null;
        this._backdrop = null;
        this._backdropInfo = null;
        this._palette = null;

        this._updateIdleId = 0;
        this._timerDeadlineUs = 0;
        this._timerTotalSec = 0;
        this._timerFocus = false;
        this._timerLastSec = -1;
        this._timerId = 0;
        this._mprisPollId = 0;
        this._volumeFlashUntilUs = 0;
        this._volumeFlashId = 0;
        this._lastVolKey = null;
        this._toast = null;
        this._toastSeq = 0;
        this._toastId = 0;
        this._dwellId = 0;
        this._dwellName = null;
        this._notifyProto = null;
        this._notes = [];
        this._noteSeq = 0;
        this._unread = 0;
        this._seen = { pos: -1, track: null, status: '', at: 0 };
        this._ai = null;
        this._bt = null;
        this._tray = null;
        this._input = null;
        this._power = null;
    }

    // ------------------------------------------------------------------ helpers
    _timeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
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

    _clear(id) {
        if (id && this._sources.has(id)) {
            GLib.source_remove(id);
            this._sources.delete(id);
        }
        return 0;
    }

    _theme() {
        return this._state && this._state.data.paletteTheme === 'light' ? 'light' : 'dark';
    }

    // ------------------------------------------------------------------ start
    start() {
        this._hideDefaultPanels();

        this._state = new StateStore((loaded) => {
            if (this._destroyed) {
                return;
            }
            this._state.data.theme = this._theme();
            this._applyMute(); // also undoes a mute left behind by a crash
            this._applyPalette();
            if (this._bar) {
                this._bar.setAutohide(Boolean(loaded.autohide));
            }
            this._queueUpdate();
        });
        this._state.data.theme = this._theme();

        try {
            this._backdrop = new Backdrop((info) => this._onBackdrop(info));
            this._backdropInfo = this._backdrop.info || null;
        } catch (e) {
            logErr(e, 'backdrop');
            this._backdrop = null;
            this._backdropInfo = null;
        }
        this._palette = this._makePalette();

        this._sys = new SysInfo(() => this._onSys());
        this._mpris = new MprisWatcher(() => this._queueUpdate());

        const changed = () => this._queueUpdate();
        this._ai = this._source('ai limits', () => new AiLimits(changed));
        this._bt = this._source('bluetooth', () => new Bluetooth(changed));
        this._tray = this._source('tray', () => new Tray(changed));
        this._input = this._source('input source', () => new InputSource(changed));
        this._power = this._source('power profile', () => new PowerProfile(changed));

        this._bar = new SmoothBar({
            palette: this._palette,
            backdrop: this._backdropInfo,
            onIslandClick: (name, rect) => this._onIslandClick(name, rect),
            onIslandHover: (name, rect, inside) => this._onIslandHover(name, rect, inside),
            onPillScroll: (d) => this._onPillScroll(d),
            onDismissToast: (id) => this._dismissToast(id),
            isPanelOpen: () => this._anyPanelOpen(),
            onAppAction: () => this._call(this._panels, 'close'),
            actions: this._actions(),
            autohide: Boolean(this._state.data.autohide),
        });

        this._panels = this._makePanels();

        this._snap = new SnapLayouts({
            isEnabled: () => Boolean(this._state && this._state.data.snapEnabled),
            isSuppressed: () => (
                this._anyPanelOpen()
                || Boolean(Main.overview && Main.overview.visible)
                || Boolean(Main.expo && Main.expo.visible)
            ),
            getTheme: () => this._theme(),
            palette: this._palette,
            backdrop: this._backdropInfo,
        });
        this._call(this._snap, 'setBackdrop', this._backdropInfo);
        this._call(this._snap, 'setPalette', this._palette);

        this._sys.start();
        this._mpris.start();
        this._snap.start();
        this._startMprisPoll();
        this._hookNotifications();
        this._updateNow();
    }

    // One data source that cannot start (no BlueZ, no XApp…) must not take the bar down.
    _source(name, make) {
        try {
            return make();
        } catch (e) {
            logErr(e, name);
            return null;
        }
    }

    _call(obj, method, ...args) {
        if (obj && typeof obj[method] === 'function') {
            try {
                return obj[method](...args);
            } catch (e) {
                logErr(e, method);
            }
        }
        return undefined;
    }

    _makePanels() {
        const Host = loadPanelHost();
        if (Host) {
            try {
                return new Host({
                    palette: this._palette,
                    backdrop: this._backdropInfo,
                    store: this._state,
                    sys: this._sys,
                    mpris: this._mpris,
                    actions: this._actions(),
                    opensPanelAt: (x, y) => Boolean(this._bar && this._bar.opensPanelAt(x, y)),
                    onChange: name => this._call(this._bar, 'setOpenPanel', name),
                });
            } catch (e) {
                logErr(e, 'PanelHost');
            }
        }
        return new PanelStub();
    }

    // ------------------------------------------------------------------ palette / backdrop
    _makePalette() {
        let accent = null;
        const info = this._backdropInfo;
        if (info && info.accent) {
            accent = info.accent;
        }
        if (!accent) {
            accent = Pal.rgb(FALLBACK_ACCENT);
        }
        return Pal.makePalette(this._theme() === 'dark', accent, 0.72);
    }

    _onBackdrop(info) {
        if (this._destroyed) {
            return;
        }
        this._backdropInfo = info || null;
        if (!this._bar) {
            // Still inside start(); the constructor result is read right after.
            return;
        }
        this._call(this._bar, 'setBackdrop', this._backdropInfo);
        this._call(this._panels, 'setBackdrop', this._backdropInfo);
        this._call(this._snap, 'setBackdrop', this._backdropInfo);
        this._applyPalette();
    }

    _applyPalette() {
        if (this._destroyed) {
            return;
        }
        try {
            this._palette = this._makePalette();
        } catch (e) {
            logErr(e, 'palette');
            return;
        }
        this._call(this._bar, 'setPalette', this._palette);
        this._call(this._panels, 'setPalette', this._palette);
        this._call(this._snap, 'setPalette', this._palette);
    }

    setTheme(theme) {
        if (!this._state) {
            return;
        }
        const next = theme === 'light' ? 'light' : 'dark';
        this._state.data.paletteTheme = next;
        this._state.data.theme = next;
        this._state.scheduleSave();
        this._applyPalette();
        this._queueUpdate();
    }

    toggleTheme() {
        this.setTheme(this._theme() === 'dark' ? 'light' : 'dark');
    }

    // ------------------------------------------------------------------ Cinnamon panels
    // Hide Cinnamon's own panels visually and release their struts without touching
    // org.cinnamon panels-enabled, so a crash or logout never leaves the user stranded.
    _hideDefaultPanels() {
        this._hiddenPanels = [];
        const pm = Main.panelManager;
        const chrome = Main.layoutManager && Main.layoutManager._chrome;
        if (!pm || !Array.isArray(pm.panels)) {
            return;
        }
        for (const panel of pm.panels) {
            if (!panel || !panel.actor) {
                continue;
            }
            let prevAffectsStruts = true;
            let prevAffectsInputRegion = true;
            let chromeTracked = false;
            if (chrome && typeof chrome._findActor === 'function') {
                const idx = chrome._findActor(panel.actor);
                if (idx !== -1) {
                    chromeTracked = true;
                    const data = chrome._trackedActors[idx];
                    prevAffectsStruts = Boolean(data.affectsStruts);
                    prevAffectsInputRegion = Boolean(data.affectsInputRegion);
                }
            }
            this._hiddenPanels.push({
                panel,
                wasVisible: Boolean(panel.actor.visible),
                wasReactive: Boolean(panel.actor.reactive),
                wasDisabled: Boolean(panel._disabled),
                prevOpacity: panel.actor.opacity,
                chromeTracked,
                prevAffectsStruts,
                prevAffectsInputRegion,
            });
            try {
                panel._disabled = true;
                panel.actor.remove_all_transitions();
                panel.actor.hide();
                panel.actor.reactive = false;
                if (chromeTracked) {
                    chrome.modifyActorParams(panel.actor, { affectsStruts: false, affectsInputRegion: false });
                }
            } catch (e) {
                logErr(e, 'hide panel');
            }
        }
        if (chrome && typeof chrome._queueUpdateRegions === 'function') {
            chrome._queueUpdateRegions();
        }
    }

    _restoreDefaultPanels() {
        const chrome = Main.layoutManager && Main.layoutManager._chrome;
        for (const rec of this._hiddenPanels) {
            const p = rec.panel;
            if (!p || !p.actor) {
                continue;
            }
            try {
                p._disabled = rec.wasDisabled;
                p.actor.remove_all_transitions();
                p.actor.opacity = rec.prevOpacity;
                p.actor.reactive = rec.wasReactive;
                if (rec.chromeTracked && chrome && typeof chrome._findActor === 'function'
                    && chrome._findActor(p.actor) !== -1) {
                    chrome.modifyActorParams(p.actor, {
                        affectsStruts: rec.prevAffectsStruts,
                        affectsInputRegion: rec.prevAffectsInputRegion,
                    });
                }
                if (rec.wasVisible) {
                    p.actor.show();
                }
            } catch (e) {
                logErr(e, 'restore panel');
            }
        }
        this._hiddenPanels = [];
        if (chrome && typeof chrome._queueUpdateRegions === 'function') {
            chrome._queueUpdateRegions();
        }
    }

    // ------------------------------------------------------------------ data → views
    _vm() {
        const nowUs = GLib.get_monotonic_time();
        const player = this._mpris ? this._mpris.getActivePlayer() : null;
        return {
            sys: this._sys ? this._sys.data : {},
            player,
            mediaPos: this._mediaPos(player, nowUs),
            timerRunning: this._timerDeadlineUs > 0,
            timerRemainingSec: this._getTimerRemainingSec(),
            timerTotalSec: this._timerTotalSec,
            timerFocus: this._timerFocus,
            volumeFlash: nowUs < this._volumeFlashUntilUs,
            toast: this._toast,
            now: new Date(),
            state: this._state ? this._state.data : {},
            palette: this._palette,
            theme: this._theme(),
            autohide: Boolean(this._state && this._state.data.autohide),
            ai: this._ai ? this._ai.data : [],
            aiBusy: Boolean(this._ai && this._ai.busy),
            bt: this._bt ? this._bt.data : { available: false, powered: false, busy: false, devices: [] },
            tray: this._tray ? this._tray.items : [],
            lang: this._input ? this._input.data : { top: '', bottom: '', name: '', count: 0 },
            power: this._power ? this._power.data : { available: false },
            notifications: this._notes,
            unread: this._unread,
        };
    }

    // MPRIS only tells the position now and then; in between it runs with the clock.
    _mediaPos(player, nowUs) {
        if (!player) {
            return 0;
        }
        const track = `${player.trackId}|${player.title}`;
        const s = this._seen;
        if (player.positionSec !== s.pos || track !== s.track || player.status !== s.status) {
            this._seen = { pos: player.positionSec, track, status: player.status, at: nowUs };
        }
        return U.livePosition(player, this._seen.at, nowUs);
    }

    getViewModel() {
        return this._vm();
    }

    _queueUpdate() {
        if (this._destroyed || this._updateIdleId) {
            return;
        }
        this._updateIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._updateIdleId = 0;
            if (!this._destroyed) {
                this._updateNow();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _updateNow() {
        if (this._destroyed || !this._bar) {
            return;
        }
        const vm = this._vm();
        try {
            this._bar.update(vm);
        } catch (e) {
            logErr(e, 'bar update');
        }
        if (this._panels && this._anyPanelOpen()) {
            this._call(this._panels, 'refresh', vm);
        }
    }

    _onSys() {
        if (this._destroyed || !this._sys) {
            return;
        }
        const s = this._sys.data;
        if (s.volumeReady) {
            const key = `${Math.round((Number(s.volume) || 0) * 100)}:${Boolean(s.muted)}`;
            if (this._lastVolKey !== null && key !== this._lastVolKey) {
                this._flashVolume();
            }
            this._lastVolKey = key;
        }
        this._queueUpdate();
    }

    _flashVolume() {
        this._volumeFlashUntilUs = GLib.get_monotonic_time() + VOLUME_FLASH_MS * 1000;
        this._volumeFlashId = this._clear(this._volumeFlashId);
        this._volumeFlashId = this._timeout(VOLUME_FLASH_MS + 20, () => {
            this._volumeFlashId = 0;
            this._queueUpdate();
            return false;
        });
        this._queueUpdate();
    }

    _onPillScroll(delta) {
        if (!this._sys || !this._sys.data.volumeReady) {
            return;
        }
        const cur = this._sys.data.muted ? 0 : Number(this._sys.data.volume) || 0;
        const next = Math.max(0, Math.min(1, Math.round((cur + 0.05 * delta) * 100) / 100));
        this._sys.setVolume(next);
        this._flashVolume();
    }

    // ------------------------------------------------------------------ panels wiring
    _anyPanelOpen() {
        if (!this._panels) {
            return false;
        }
        try {
            return PANEL_NAMES.some(n => this._panels.isOpen(n));
        } catch (_e) {
            return false;
        }
    }

    _cancelDwell() {
        this._dwellId = this._clear(this._dwellId);
        this._dwellName = null;
    }

    _onIslandHover(name, _rect, inside) {
        if (this._destroyed || !this._panels) {
            return;
        }
        if (!inside) {
            if (this._dwellName === name) {
                this._cancelDwell();
            }
            this._call(this._panels, 'hoverLeft', name);
            return;
        }
        if (name === 'cpu' || name === 'ram') {
            this._call(this._panels, 'warm');
        }
        this._cancelDwell();
        this._dwellName = name;
        this._dwellId = this._timeout(this._anyPanelOpen() ? SWITCH_DWELL_MS : HOVER_DWELL_MS, () => {
            this._dwellId = 0;
            this._dwellName = null;
            if (this._bar) {
                this._call(this._panels, 'refresh', this._vm());
                this._call(this._panels, 'open', name, this._bar.getIslandRect(name), { hover: true });
            }
            return false;
        });
    }

    _onIslandClick(name, rect) {
        this._openPanel(ISLAND_TO_PANEL[name] || name, rect, true);
    }

    _openPanel(panel, rect, toggle = false) {
        if (this._destroyed || !this._panels || !this._bar || !PANEL_NAMES.includes(panel)) {
            return;
        }
        this._cancelDwell();
        this._call(this._snap, 'hide');
        const anchor = rect || this._bar.getIslandRect(PANEL_TO_ISLAND[panel] || panel);
        this._call(this._panels, 'refresh', this._vm());
        this._call(this._panels, toggle ? 'toggle' : 'open', panel, anchor);
        this._bar.reevaluate();
    }

    _showNotes() {
        this._unread = 0;
        if (this._panels) {
            if (this._panels.isOpen('home') && this._panels.homeTab === 'notes') {
                this._call(this._panels, 'close');
            } else {
                this._panels.homeTab = 'notes';
                this._call(this._panels, 'close', 'home');
                this._openPanel('home');
            }
        }
        this._queueUpdate();
    }

    _actions() {
        return {
            startTimer: (min, opts) => this._startTimer(min, opts),
            cancelTimer: () => this._cancelTimer(true),
            toggleTheme: () => this.toggleTheme(),
            toggleQuiet: () => this._toggleFlag('quiet'),
            toggleSnap: () => {
                this._toggleFlag('snapEnabled');
                if (this._state && !this._state.data.snapEnabled) {
                    this._call(this._snap, 'hide');
                }
            },
            toggleAutohide: () => this.toggleAutohide(),
            setVolume: (r) => {
                if (this._sys) {
                    this._sys.setVolume(Math.max(0, Math.min(1, Number(r) || 0)));
                }
            },
            toggleMute: () => this._sys && this._sys.toggleMute(),
            playPause: () => this._mpris && this._mpris.playPause(),
            next: () => this._mpris && this._mpris.next(),
            prev: () => this._mpris && this._mpris.previous(),
            seek: (r) => this._mpris && this._mpris.seekToRatio(r),
            launchApp: (app) => this._launchApp(app),
            refreshAi: () => {
                if (this._ai) {
                    this._ai.refresh();
                    this._queueUpdate();
                }
            },
            btPower: (on) => this._bt && this._bt.setPowered(on),
            btToggle: (path) => this._bt && this._bt.toggleDevice(path),
            trayClick: (id, button, x, y, time) => {
                if (this._tray) {
                    this._tray.press(id, button, x, y, time);
                    this._tray.release(id, button, x, y, time);
                }
            },
            nextInput: () => this._input && this._input.next(),
            nextPower: () => this._power && this._power.next(),
            showDesktop: () => {
                this._call(this._panels, 'close');
                global.workspace_manager.toggle_desktop(global.get_current_time());
            },
            openPanel: (name) => this._openPanel(name),
            showNotes: () => this._showNotes(),
            clearUnread: () => {
                if (this._unread) {
                    this._unread = 0;
                    this._queueUpdate();
                }
            },
            dismissNotification: (id) => {
                this._notes = this._notes.filter(n => n.id !== id);
                this._queueUpdate();
            },
            setOutput: (id) => this._sys && this._sys.setOutput(id),
            addTodo: (text) => Boolean(this._state && this._state.addTodo(text)),
            toggleTodo: (id) => this._state && this._state.toggleTodo(id),
            removeTodo: (id) => this._state && this._state.removeTodo(id),
            dismissToast: () => this._dismissToast(this._toast ? this._toast.id : null),
            refresh: () => this._queueUpdate(),
            getViewModel: () => this._vm(),
            closePanels: () => this._call(this._panels, 'close'),
        };
    }

    // Quiet mode and a running focus timer switch the system's own notification banners off.
    _applyMute() {
        if (!this._state) {
            return;
        }
        const want = !this._destroyed && (this._state.data.quiet || (this._timerFocus && this._timerDeadlineUs > 0));
        if (want === this._state.data.muted) {
            return;
        }
        const s = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.notifications' });
        if (want && !s.get_boolean('display-notifications')) {
            return; // already off by the user's own choice: not ours to switch back on
        }
        s.set_boolean('display-notifications', !want);
        this._state.data.muted = want;
        this._state.scheduleSave();
    }

    _muted() {
        return Boolean(this._state && (this._state.data.quiet || this._state.data.muted));
    }

    _toggleFlag(key) {
        if (!this._state) {
            return;
        }
        this._state.data[key] = !this._state.data[key];
        this._state.scheduleSave();
        this._applyMute();
        this._queueUpdate();
    }

    toggleAutohide() {
        if (!this._state) {
            return;
        }
        this._state.data.autohide = !this._state.data.autohide;
        this._state.scheduleSave();
        if (this._bar) {
            this._bar.setAutohide(this._state.data.autohide);
        }
        this._queueUpdate();
    }

    _launchApp(app) {
        if (!app) {
            return;
        }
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
        if (this._bar) {
            this._bar.hopApp(app);
        }
    }

    // ------------------------------------------------------------------ timer
    _getTimerRemainingSec() {
        if (this._timerDeadlineUs <= 0) {
            return 0;
        }
        return Math.max(0, Math.ceil((this._timerDeadlineUs - GLib.get_monotonic_time()) / 1e6));
    }

    _startTimer(minutes, opts = {}) {
        this._cancelTimer(false);
        const mins = Math.max(0.05, Number(minutes) || 25);
        this._timerTotalSec = Math.round(mins * 60);
        this._timerFocus = Boolean(opts && opts.focus);
        this._timerDeadlineUs = GLib.get_monotonic_time() + Math.round(mins * 60 * 1e6);
        this._timerLastSec = this._getTimerRemainingSec();
        this._applyMute();
        this._queueUpdate();
        this._timerId = this._timeout(TIMER_TICK_MS, () => {
            if (this._timerDeadlineUs <= 0) {
                this._timerId = 0;
                return false;
            }
            const rem = this._getTimerRemainingSec();
            if (rem <= 0) {
                this._timerId = 0;
                this._timerDeadlineUs = 0;
                this._timerLastSec = -1;
                this._applyMute();
                this._queueUpdate();
                if (!this._state || !this._state.data.quiet) {
                    try {
                        Main.notify('Smooth Pro', this._timerFocus
                            ? 'Hết giờ tập trung! Hãy nghỉ ngơi một chút.'
                            : 'Hết giờ hẹn!');
                    } catch (e) {
                        logErr(e, 'notify');
                    }
                }
                return false;
            }
            if (rem !== this._timerLastSec) {
                this._timerLastSec = rem;
                this._queueUpdate();
            }
            return true;
        });
    }

    _cancelTimer(refresh) {
        this._timerId = this._clear(this._timerId);
        this._timerDeadlineUs = 0;
        this._timerLastSec = -1;
        this._applyMute();
        if (refresh && !this._destroyed) {
            this._queueUpdate();
        }
    }

    // ------------------------------------------------------------------ mpris
    // The bar shows the remaining time, so the position is checked against the player regularly.
    _startMprisPoll() {
        this._mprisPollId = this._timeout(MPRIS_POLL_MS, () => {
            const p = this._mpris && this._mpris.getActivePlayer();
            if (p && p.status === 'Playing') {
                this._mpris.pollPosition();
            }
            return Boolean(this._mpris);
        });
    }

    // ------------------------------------------------------------------ notifications → toast
    _hookNotifications() {
        let proto = null;
        try {
            const MT = imports.ui.messageTray;
            proto = MT && MT.Source ? MT.Source.prototype : null;
        } catch (_e) {
            proto = null;
        }
        if (!proto || typeof proto.notify !== 'function' || proto.__smoothProOrig) {
            return;
        }
        const orig = proto.notify;
        const self = this;
        proto.notify = function (notification) {
            try {
                if (controller === self && !self._destroyed) {
                    self._onNotification(this, notification);
                }
            } catch (e) {
                logErr(e, 'notification hook');
            }
            return orig.apply(this, arguments);
        };
        proto.__smoothProOrig = orig;
        this._notifyProto = proto;
    }

    _unhookNotifications() {
        const proto = this._notifyProto;
        if (proto && proto.__smoothProOrig) {
            proto.notify = proto.__smoothProOrig;
            delete proto.__smoothProOrig;
        }
        this._notifyProto = null;
    }

    _onNotification(source, n) {
        if (!n) {
            return;
        }
        let body = '';
        try {
            const hl = n._bodyUrlHighlighter;
            if (hl && hl.actor) {
                body = hl.actor.get_text ? hl.actor.get_text() : (hl.actor.clutter_text ? hl.actor.clutter_text.text : '');
            }
        } catch (_e) {
            body = '';
        }
        if (!body && typeof n.bannerBodyText === 'string') {
            body = n.bannerBodyText;
        }
        let gicon = null;
        let iconName = null;
        try {
            if (n._icon && n._icon.gicon) {
                gicon = n._icon.gicon;
            } else if (n._icon && n._icon.icon_name) {
                iconName = n._icon.icon_name;
            }
        } catch (_e) {
            // Optional.
        }
        if (!gicon && !iconName) {
            try {
                if (source && source.icon instanceof Gio.Icon) {
                    gicon = source.icon;
                } else if (source && typeof source.iconName === 'string' && source.iconName) {
                    iconName = source.iconName;
                }
            } catch (_e) {
                // Optional.
            }
        }
        const app = source && typeof source.title === 'string' ? source.title : '';
        const note = {
            title: typeof n.title === 'string' && n.title ? n.title : app,
            body: String(body || '').replace(/<[^>]*>/g, ''),
            app,
            gicon,
            iconName,
        };
        // Kept in memory only: notifications can hold private text.
        this._notes = [{ id: ++this._noteSeq, ts: Date.now(), ...note }].concat(this._notes).slice(0, MAX_NOTES);
        const reading = this._panels && this._panels.isOpen('home') && this._panels.homeTab === 'notes';
        this._unread = reading ? 0 : this._unread + 1;
        if (this._muted()) {
            this._queueUpdate();
        } else {
            this._showToast(note);
        }
    }

    _showToast(t) {
        this._toast = Object.assign({ id: ++this._toastSeq }, t);
        this._toastId = this._clear(this._toastId);
        this._toastId = this._timeout(TOAST_MS, () => {
            this._toastId = 0;
            this._toast = null;
            this._queueUpdate();
            return false;
        });
        this._queueUpdate();
    }

    _dismissToast(id) {
        if (!this._toast || (id !== null && id !== undefined && id !== this._toast.id)) {
            return;
        }
        this._toastId = this._clear(this._toastId);
        this._toast = null;
        this._queueUpdate();
    }

    // ------------------------------------------------------------------ teardown
    destroy() {
        if (this._destroyed) {
            return;
        }
        this._destroyed = true;
        if (this._state && this._state.data.muted) {
            this._applyMute();
            this._state.saveNow();
        }
        this._unhookNotifications();
        if (this._updateIdleId) {
            GLib.source_remove(this._updateIdleId);
            this._updateIdleId = 0;
        }
        for (const id of this._sources) {
            try {
                GLib.source_remove(id);
            } catch (_e) {
                // Ignore.
            }
        }
        this._sources.clear();
        require('./views/kit').dropDeferred();

        for (const key of ['_panels', '_snap', '_bar', '_ai', '_bt', '_tray', '_input', '_power', '_mpris', '_sys', '_state', '_backdrop']) {
            const obj = this[key];
            this[key] = null;
            if (obj && typeof obj.destroy === 'function') {
                try {
                    obj.destroy();
                } catch (e) {
                    logErr(e, `destroy ${key}`);
                }
            }
        }
        try {
            const M = require('./motion');
            if (typeof M.cancelAll === 'function') {
                M.cancelAll();
            }
        } catch (_e) {
            // Motion not loaded.
        }
        this._restoreDefaultPanels();
    }
}

function init() {
    // Nothing to prepare.
}

function enable() {
    if (controller) {
        disable();
    }
    controller = new SmoothProController();
    global.__smoothProController = controller;
    try {
        controller.start();
    } catch (e) {
        logErr(e, 'enable');
        disable();
        throw e;
    }
}

function disable() {
    const active = controller;
    controller = null;
    global.__smoothProController = null;
    if (active) {
        active.destroy();
    }
}

module.exports = { init, enable, disable };
