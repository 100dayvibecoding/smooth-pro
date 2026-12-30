'use strict';
// The right-hand group of the bar: CPU, RAM, network, AI limits, music, tray and status.
// These methods are mixed into SmoothBar (`this` is the bar).

const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const Pango = imports.gi.Pango;
const St = imports.gi.St;

const L = require('./logic');
const M = require('./motion');
const FX = require('./effects');
const Glyphs = require('./glyphs');
const Clock = require('./clock');
const { mainLeft } = require('./ailimits');
const { cssOf, rgbaOf, src, roundRect, paintRing, paintNote, volumeIconName } = require('./barpaint');

const H = 36;
const ART = 27;
const COLUMN = 132;
const DISC = 27;
const DISC_GAP = 6;

function clampPct(v) {
    return Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
}

function loadRole(pct) {
    return pct >= 92 ? 'bad' : pct >= 85 ? 'warn' : 'accent';
}

// "1h 24m", "1d 4h", "5m"
function span(sec) {
    const s = Math.max(0, Math.floor(sec));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

function trayIconProps(item) {
    return item.iconName.startsWith('/')
        ? { gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(item.iconName) }) }
        : { icon_name: item.iconName };
}

module.exports = {
    _buildRight() {
        this._gauge = { cpu: { v: 0, role: 'accent' }, ram: { v: 0, role: 'accent' } };
        this._buildGauge('cpu', 'chip');
        this._buildGauge('ram', 'memory');
        this._buildNet();
        this._buildAi();
        this._buildMedia();
        this._buildTray();
        this._buildStatus();
    },

    // ---- a clickable spot inside an island, with its own highlight and tooltip
    _item({ name, child, w, h = 30, r = 10, tip = null, onClick = null, onButton = null, onScroll = null }) {
        const sf = this._sf;
        const a = new St.Widget({
            name, reactive: true, track_hover: true,
            layout_manager: new Clutter.BinLayout(),
            height: Math.round(h * sf),
            y_align: Clutter.ActorAlign.CENTER,
        });
        if (w) {
            a.width = Math.round(w * sf);
        }
        child.x_align = Clutter.ActorAlign.CENTER;
        child.y_align = Clutter.ActorAlign.CENTER;
        child.x_expand = true;
        child.y_expand = true;
        child.set_pivot_point(0.5, 0.5);
        a.add_child(child);
        this._custom(a, p => a.set_style(`border-radius: ${r}px; background-color: ${a.hover ? cssOf(p.track) : 'transparent'};`));
        let pressed = 0;
        a.connect('notify::hover', () => {
            const e = this._styled.get(a);
            if (e) {
                this._restyle(e);
            }
            if (a.hover) {
                this._tip.arm(a, typeof tip === 'function' ? tip() : tip);
            } else {
                this._tip.hide(a);
                if (pressed) {
                    pressed = 0;
                    FX.release(child);
                }
            }
        });
        a.connect('destroy', () => {
            M.cancel(child);
            if (!this._destroyed) {
                this._tip.hide(a);
            }
        });
        a.connect('button-press-event', (_a, ev) => {
            pressed = ev.get_button();
            this._tip.hide(a);
            FX.press(child);
            return Clutter.EVENT_STOP;
        });
        a.connect('button-release-event', (_a, ev) => {
            const b = ev.get_button();
            if (pressed !== b) {
                return Clutter.EVENT_STOP;
            }
            pressed = 0;
            FX.release(child);
            const time = ev.get_time();
            // Not inside the signal: a click may rebuild the island this item lives in.
            this._soon(() => {
                if (onButton) {
                    onButton(b, a, time);
                } else if (onClick && b === 1) {
                    onClick();
                }
            });
            return Clutter.EVENT_STOP;
        });
        if (onScroll) {
            a.connect('scroll-event', (_a, ev) => {
                const d = ev.get_scroll_direction();
                if (d === Clutter.ScrollDirection.UP || d === Clutter.ScrollDirection.DOWN) {
                    onScroll(d === Clutter.ScrollDirection.UP ? 1 : -1);
                }
                return Clutter.EVENT_STOP;
            });
        }
        return a;
    },

    _act(name, ...args) {
        if (this._actions[name]) {
            this._actions[name](...args);
        }
    },

    // Labels whose text did not change are left alone: no relayout, no flicker.
    _text(label, text) {
        if (label.text !== text) {
            label.text = text;
        }
    },

    // ---- CPU, RAM
    _buildGauge(name, glyph) {
        const isl = this._makeIsland(name, H);
        const g = this._gauge[name];
        const shown = { v: 0 };
        this._animObjs.add(shown);
        const f = this._flow();
        f.gap(10);
        g.area = f.add(this._area(23, 23, (cr, w, h) => {
            paintRing(cr, w / 2, h / 2, 10.2, 2.3, shown.v, rgbaOf(this._roleColor(g.role)), rgbaOf(this._pal.track));
            cr.translate(w / 2 - 5.5, h / 2 - 5.5);
            Glyphs.paint(glyph, cr, 11, 11, this._pal.dim, 1.5);
        }));
        g.area.name = `smooth-pro-${name}-ring`;
        f.gap(8);
        g.label = f.add(this._label('0%', 13, 600, 'text'));
        f.gap(13);
        g.shown = shown;
        this._setBox(isl, f.box);
        this._sized(g.label, '88%', 1);
    },

    _updateGauge(name, value) {
        const g = this._gauge[name];
        const pct = clampPct(value);
        this._text(g.label, `${pct}%`);
        const role = loadRole(pct);
        if (role !== g.role) {
            g.role = role;
            g.area.queue_repaint();
        }
        this._setRole(g.label, pct >= 85 ? role : 'text');
        if (g.v !== pct / 100) {
            g.v = pct / 100;
            M.springTo(g.shown, 'v', g.v, M.Motion.follow, { onUpdate: () => g.area.queue_repaint() });
        }
    },

    // ---- network
    _buildNet() {
        const isl = this._makeIsland('net', H);
        const f = this._flow();
        f.gap(12);
        f.add(this._label('↓', 12, 600, 'accent')).opacity = 170;
        f.gap(5);
        this._netDown = f.add(this._label('0 KB/s', 13, 600, 'text'));
        f.gap(10);
        f.add(this._label('↑', 12, 600, 'accent')).opacity = 170;
        f.gap(5);
        this._netUp = f.add(this._label('0 KB/s', 13, 600, 'text'));
        f.gap(8);
        this._setBox(isl, f.box);
        this._sized(this._netDown, '888 KB/s', 0);
        this._sized(this._netUp, '888 KB/s', 0);
    },

    // ---- AI limits
    _buildAi() {
        const isl = this._makeIsland('ai', H);
        const f = this._flow();
        f.gap(10);
        this._aiDiscs = {};
        ['claude', 'codex', 'antigravity'].forEach((id, i) => {
            if (i) {
                f.gap(DISC_GAP);
            }
            const d = { left: null, shown: { v: 0 } };
            this._animObjs.add(d.shown);
            d.area = f.add(this._area(DISC, DISC, (cr, w, h) => {
                const role = d.left === null || d.left > 20 ? 'accent' : d.left > 8 ? 'warn' : 'bad';
                paintRing(cr, w / 2, h / 2, 11.8, 1.9, d.shown.v, rgbaOf(this._roleColor(role)), rgbaOf(this._pal.track));
                Glyphs.brand(id, cr, w / 2, h / 2, 18);
            }));
            d.area.name = `smooth-pro-ai-${id}`;
            this._aiDiscs[id] = d;
        });
        f.gap(10);
        this._setBox(isl, f.box);
    },

    _updateAi(plans) {
        for (const p of plans || []) {
            const d = this._aiDiscs[p.id];
            const left = mainLeft(p);
            if (!d || d.left === left) {
                continue;
            }
            d.left = left;
            M.springTo(d.shown, 'v', (left || 0) / 100, M.Motion.panel, { onUpdate: () => d.area.queue_repaint() });
        }
    },

    // ---- music
    _buildMedia() {
        const isl = this._makeIsland('media', H);
        isl.shown = false;
        isl.wrap.clip_to_allocation = true;
        const sf = this._sf;
        const f = this._flow();
        f.gap(9);
        const art = new St.Widget({
            layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER,
            width: Math.round(ART * sf), height: Math.round(ART * sf),
        });
        this._artNote = this._area(ART, ART, (cr, w, h) => {
            src(cr, rgbaOf(this._pal.track));
            roundRect(cr, 0, 0, w, h, 7);
            cr.fill();
            paintNote(cr, w / 2, h / 2, 16, rgbaOf(this._pal.dim));
        });
        art.add_child(this._artNote);
        f.add(art);
        f.gap(8);
        const col = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER, width: Math.round(COLUMN * sf) });
        this._mediaTitle = this._label('', 12, 600, 'text', { ellipsize: true });
        col.add_child(this._mediaTitle);
        this._mediaFrac = 0;
        this._mediaLine = this._area(COLUMN, 7, (cr, w, h) => {
            const y = h - 2.6;
            src(cr, rgbaOf(this._pal.track));
            roundRect(cr, 0, y, w, 2.4, 1.2);
            cr.fill();
            if (this._mediaFrac > 0) {
                src(cr, rgbaOf(this._pal.accent));
                roundRect(cr, 0, y, Math.max(2.4, w * this._mediaFrac), 2.4, 1.2);
                cr.fill();
            }
        });
        col.add_child(this._mediaLine);
        f.add(col);
        f.gap(7);
        this._mediaTime = f.add(this._label('0:00', 12, 500, 'dim'));
        f.gap(5);
        this._playGlyph = 'pause';
        this._playIcon = this._area(16, 16, (cr, w, h) => Glyphs.paint(this._playGlyph, cr, w, h, this._pal.text));
        f.add(this._item({ name: 'smooth-pro-media-play', child: this._playIcon, w: 30, r: 15, onClick: () => this._act('playPause') }));
        f.gap(12);
        this._setBox(isl, f.box);
        this._artHolder = art;
        this._artUrl = null;
    },

    _updateMedia(vm) {
        const isl = this.islands.media;
        const p = vm.player;
        isl.shown = Boolean(p && (p.status === 'Playing' || p.status === 'Paused'));
        if (!isl.shown) {
            return;
        }
        this._text(this._mediaTitle, L.compactText(p.title || 'Đang phát', 80));
        const len = Number(p.lengthSec) || 0;
        const pos = Math.max(0, Number(vm.mediaPos) || 0);
        const frac = len > 0 ? Math.min(1, pos / len) : 0;
        if (Math.abs(frac - this._mediaFrac) * COLUMN > 0.2) {
            this._mediaFrac = frac;
            this._mediaLine.queue_repaint();
        }
        const template = (len || pos) >= 3600 ? '8:88:88' : (len || pos) >= 600 ? '88:88' : '8:88';
        if (template !== this._mediaTemplate) {
            this._mediaTemplate = template;
            this._sized(this._mediaTime, template, 1);
        }
        const show = Math.floor(len > 0 ? len - pos : pos);
        this._text(this._mediaTime, show >= 3600
            ? `${Math.floor(show / 3600)}:${L.formatTime(show % 3600)}`
            : L.formatTime(show).replace(/^0(\d:)/, '$1'));
        const glyph = p.status === 'Playing' ? 'pause' : 'play';
        if (this._playGlyph !== glyph) {
            this._playGlyph = glyph;
            this._playIcon.queue_repaint();
        }
        if (p.artUrl !== this._artUrl) {
            this._artUrl = p.artUrl;
            for (const c of this._artHolder.get_children()) {
                if (c !== this._artNote) {
                    c.destroy();
                }
            }
            const art = Boolean(p.artUrl) && Gio.File.new_for_uri(p.artUrl).query_exists(null);
            this._artNote.visible = !art;
            if (art) {
                this._artHolder.add_child(new St.Widget({
                    name: 'smooth-pro-bar-art', x_expand: true, y_expand: true,
                    style: `border-radius: 7px; background-image: url("${p.artUrl}"); background-size: cover;`,
                }));
            }
        }
    },

    // ---- tray
    _buildTray() {
        const isl = this._makeIsland('tray', H);
        isl.shown = false;
        isl.wrap.clip_to_allocation = true;
        const f = this._flow();
        f.gap(5);
        this._chevron = this._area(16, 16, (cr, w, h) => Glyphs.paint('chevron', cr, w, h, this._pal.text));
        f.add(this._item({
            name: 'smooth-pro-tray-chevron', child: this._chevron, w: 32, r: 15,
            tip: 'Biểu tượng ẩn', onClick: () => this._click('tray'),
        }));
        this._trayIcon = new St.Icon({ icon_size: 18 });
        this._register(this._trayIcon, { kind: 'icon', role: 'text' });
        this._trayItem = null;
        f.add(this._item({
            name: 'smooth-pro-tray-icon', child: this._trayIcon, w: 32, r: 15,
            tip: () => this._trayItem && this._trayItem.name,
            onButton: (b, a, time) => {
                if (this._trayItem) {
                    const [x, y] = a.get_transformed_position();
                    this._act('trayClick', this._trayItem.id, b, x, y, time);
                }
            },
        }));
        f.gap(5);
        this._setBox(isl, f.box);
    },

    _updateTray(items) {
        const list = items || [];
        this.islands.tray.shown = list.length > 0;
        const it = list[list.length - 1] || null;
        if (it && (!this._trayItem || it.iconName !== this._trayItem.iconName)) {
            this._trayIcon.set(trayIconProps(it));
        }
        this._trayItem = it;
    },

    // The controller tells which panel is open: the chevron turns over while the tray is.
    setOpenPanel(name) {
        if (!this._destroyed && this._chevron) {
            M.springTo(this._chevron, 'rotation_angle_z', name === 'tray' ? 180 : 0, M.Motion.follow);
        }
    },

    // ---- status
    _twoLines(size1, size2, role2) {
        const col = new St.BoxLayout({ vertical: true });
        const top = this._label('', size1, 600, 'text');
        const bottom = this._label('', size2, role2 === 'text' ? 600 : 400, role2);
        for (const l of [top, bottom]) {
            l.x_align = Clutter.ActorAlign.CENTER;
            l.clutter_text.line_alignment = Pango.Alignment.CENTER;
            col.add_child(l);
        }
        return { col, top, bottom };
    },

    _buildStatus() {
        const isl = this._makeIsland('status', H);
        const f = this._flow();
        f.gap(5);

        const head = new St.BoxLayout({});
        head.add_child(this._area(18, 18, (cr, w, h) => Glyphs.paint('headphones', cr, w, h, this._pal.text)));
        head.add_child(this._gap(6));
        this._btLabel = this._label('', 12.5, 400, 'dim');
        head.add_child(this._btLabel);
        const pad = new St.BoxLayout({});
        pad.add_child(this._gap(8));
        pad.add_child(head);
        pad.add_child(this._gap(8));
        this._btItem = f.add(this._item({
            name: 'smooth-pro-status-bt', child: pad,
            tip: () => this._btTip, onClick: () => this._click('bluetooth'),
        }));
        this._btItem.hide();

        const lang = this._twoLines(11, 11, 'text');
        this._lang = lang;
        this._langItem = f.add(this._item({
            name: 'smooth-pro-status-lang', child: lang.col, w: 40,
            tip: () => this._langTip, onClick: () => this._act('nextInput'),
        }));

        const net = new St.Widget({ layout_manager: new Clutter.BinLayout() });
        this._wired = this._area(19, 19, (cr, w, h) => Glyphs.paint('ethernet', cr, w, h, this._pal.text));
        this._wifi = this._icon('network-wireless-signal-excellent-symbolic', 16, 'text');
        this._wifi.x_align = Clutter.ActorAlign.CENTER;
        net.add_child(this._wired);
        net.add_child(this._wifi);
        f.add(this._item({
            name: 'smooth-pro-status-net', child: net, w: 31,
            tip: () => this._netTip, onClick: () => this._click('status'),
        }));

        this._volIcon = this._icon('audio-volume-high-symbolic', 16, 'text');
        f.add(this._item({
            name: 'smooth-pro-status-volume', child: this._volIcon, w: 31,
            tip: () => this._volTip, onClick: () => this._click('status'),
            onScroll: d => this._onPillScroll && this._onPillScroll(d),
        }));

        this._batBox = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
        this._batBox.add_child(this._gap(5));
        this._batIcon = this._icon('battery-level-80-symbolic', 16, 'text');
        this._batBox.add_child(this._batIcon);
        this._batBox.add_child(this._gap(4));
        this._batLabel = this._label('0%', 12.5, 400, 'dim');
        this._batBox.add_child(this._batLabel);
        this._batBox.add_child(this._gap(4));
        this._batBox.hide();
        f.add(this._batBox);
        f.gap(4);

        this._clock = this._twoLines(12.5, 12, 'dim');
        const clockPad = new St.BoxLayout({});
        clockPad.add_child(this._gap(7));
        clockPad.add_child(this._clock.col);
        clockPad.add_child(this._gap(7));
        f.add(this._item({ name: 'smooth-pro-status-clock', child: clockPad, h: 32, onClick: () => this._click('pill') }));

        this._unread = 0;
        const bell = this._area(20, 20, (cr, w, h) => {
            cr.save();
            cr.translate(1, 1);
            Glyphs.paint('bell', cr, 18, 18, this._pal.text);
            cr.restore();
            if (this._unread > 0) {
                src(cr, rgbaOf(this._pal.accent));
                cr.arc(w - 4, 4, 2.7, 0, Math.PI * 2);
                cr.fill();
            }
        });
        this._bell = bell;
        f.add(this._item({
            name: 'smooth-pro-status-bell', child: bell, w: 32,
            tip: () => (this._unread ? `${this._unread} thông báo mới` : 'Thông báo'),
            onClick: () => this._act('showNotes'),
        }));

        const line = new St.Widget({ width: Math.max(1, Math.round(1.5 * this._sf)), height: Math.round(16 * this._sf) });
        this._custom(line, p => line.set_style(`background-color: ${cssOf(p.faint)};`));
        f.add(this._item({
            name: 'smooth-pro-status-desktop', child: line, w: 12, r: 6,
            tip: 'Hiện màn hình nền', onClick: () => this._act('showDesktop'),
        }));
        f.gap(6);
        this._setBox(isl, f.box);
    },

    _updateStatus(vm) {
        const sys = vm.sys || {};
        const dev = ((vm.bt && vm.bt.devices) || []).find(d => d.connected && d.battery !== null);
        this._btItem.visible = Boolean(dev);
        if (dev) {
            this._text(this._btLabel, `${dev.battery}%`);
            this._btTip = `Pin Bluetooth · ${dev.name}`;
        }
        const lang = vm.lang || {};
        this._langItem.visible = Boolean(lang.top);
        this._text(this._lang.top, lang.top || '');
        this._text(this._lang.bottom, lang.bottom || '');
        this._langTip = lang.name || '';

        const offline = sys.netOnline === false;
        this._wired.visible = !sys.netWireless && !offline;
        this._wifi.visible = !this._wired.visible;
        const wifi = offline ? 'network-offline-symbolic' : 'network-wireless-signal-excellent-symbolic';
        if (this._wifi.icon_name !== wifi) {
            this._wifi.icon_name = wifi;
        }
        this._netTip = offline ? 'Không có mạng' : `${sys.netKind || 'Mạng'} · Đã kết nối`;
        const vol = volumeIconName(Number(sys.volume) || 0, Boolean(sys.muted));
        if (this._volIcon.icon_name !== vol) {
            this._volIcon.icon_name = vol;
        }
        this._volTip = sys.muted ? 'Đã tắt tiếng' : `Âm lượng ${clampPct(sys.volume * 100)}%`;

        const hasBat = typeof sys.batteryPct === 'number';
        this._batBox.visible = hasBat;
        if (hasBat) {
            const b = clampPct(sys.batteryPct);
            this._batIcon.icon_name = `battery-level-${Math.round(b / 10) * 10}${sys.batteryCharging ? '-charging' : ''}-symbolic`;
            this._text(this._batLabel, `${b}%`);
        }
        this._text(this._clock.top, Clock.timeText());
        this._text(this._clock.bottom, Clock.dateText());
        const unread = Number(vm.unread) || 0;
        if (unread !== this._unread) {
            this._unread = unread;
            this._bell.queue_repaint();
        }
    },

    _updateRight(vm) {
        const sys = vm.sys || {};
        this._updateGauge('cpu', sys.cpu);
        this._updateGauge('ram', sys.ram);
        this._text(this._netDown, L.formatRate(Number(sys.netRx) || 0));
        this._text(this._netUp, L.formatRate(Number(sys.netTx) || 0));
        this._updateAi(vm.ai);
        this._updateMedia(vm);
        this._updateTray(vm.tray);
        this._updateStatus(vm);
    },
};
// Not methods of the bar: shared with the views.
Object.defineProperty(module.exports, 'helpers', { value: { span, trayIconProps }, enumerable: false });
