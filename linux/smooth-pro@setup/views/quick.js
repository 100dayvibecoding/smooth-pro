'use strict';
// Quick settings: connections, brightness + volume, toggles, power.

const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const { spawn, firstCmd } = require('./views/kit');

const W = 384;
const PAD = 18;
const IN = W - 2 * PAD; // 348
const GAP = 8;
const LATER_MS = 350;

const SHOT = ['gnome-screenshot -i', 'flameshot gui', 'xfce4-screenshooter', 'spectacle'];
const PICK = ['gpick -p', 'xcolor', 'kcolorchooser', 'gcolor3', 'zenity --color-selection'];
const NIGHT = 'org.cinnamon.settings-daemon.plugins.color';

function nightSettings() {
    const src = Gio.SettingsSchemaSource.get_default();
    return src.lookup(NIGHT, true) ? new Gio.Settings({ schema_id: NIGHT }) : null;
}

class QuickView {
    constructor(ctx) {
        this.ctx = ctx;
        const K = (this.K = ctx.kit);
        this._destroyed = false;
        this._sigs = {};
        this._outputsOpen = false;
        this._night = nightSettings();
        this._shot = firstCmd(SHOT);
        this._pick = firstCmd(PICK);
        this.actor = K.box({ vertical: true, spacing: 10, name: 'smooth-pro-quick-panel', style: `width: ${IN}px; padding: ${PAD}px;` });

        this._tiles = K.box({ vertical: true, spacing: GAP });
        this.actor.add_child(this._tiles);
        this._brightSlot = K.box({ vertical: true });
        this._brightSlot.hide();
        this.actor.add_child(this._brightSlot);
        this._buildVolume();
        this._outputs = K.box({ vertical: true, spacing: 2 });
        this._outputs.hide();
        this.actor.add_child(this._outputs);
        this._toggles = K.box({ vertical: true, spacing: GAP });
        this.actor.add_child(this._toggles);
        this.actor.add_child(this._footer());

        this.refresh(ctx.vm());
        ctx.host.brightness(info => this._setBrightness(info));
    }

    _open(cmd) {
        this.ctx.host.close();
        spawn(cmd);
    }

    // Rebuild a section only when what it shows changed.
    _changed(key, value) {
        const sig = JSON.stringify(value);
        if (this._sigs[key] === sig) {
            return false;
        }
        this._sigs[key] = sig;
        return true;
    }

    // ---- connection tiles
    _tile({ glyph, title, sub, on, onClick, onMore, name }) {
        const K = this.K;
        const row = K.box({ spacing: 10, style: `padding: 0 ${onMore ? 4 : 10}px 0 11px; height: 58px;` });
        row.add_child(K.disc(glyph(on ? 'onAccent' : 'text'), 34, { bg: on ? 'accent' : 'track' }));
        const v = K.box({ vertical: true, expand: true, yAlign: Clutter.ActorAlign.CENTER, spacing: 1 });
        v.add_child(K.label(title, { size: 13, weight: 600 }));
        v.add_child(K.label(sub, { size: 12, color: 'dim' }));
        row.add_child(v);
        if (onMore) {
            row.add_child(K.button({
                child: K.icon('go-next-symbolic', 12, 'dim'), style: 'width: 26px; height: 40px;',
                hover: `background-color: ${K.c('track')};`, radius: 9, press: 0.9, name: `${name}-more`, accessible: `${title}: thêm`, onClick: onMore,
            }));
        }
        return K.button({
            child: row, name, fill: true, radius: 14, press: 0.97, accessible: `${title}: ${sub}`, onClick,
            style: `width: ${(IN - GAP) / 2}px; height: 58px; background-color: ${on ? K.c('accent', 0.26) : K.c('card')};`,
            hover: `background-color: ${on ? K.c('accent', 0.34) : K.c('track')};`,
        });
    }

    _buildTiles(vm) {
        const s = vm.sys || {};
        const bt = vm.bt || { devices: [] };
        const power = vm.power || {};
        const dev = bt.devices.find(d => d.connected);
        const btSub = !bt.available ? 'Không có' : !bt.powered ? 'Đang tắt' : dev ? dev.name : 'Đang bật';
        const data = [s.netOnline, s.netKind, bt.powered, btSub, s.muted, s.sinkName, power.name];
        if (!this._changed('tiles', data)) {
            return;
        }
        const K = this.K;
        const a = this.ctx.actions;
        const online = s.netOnline !== false;
        const net = firstCmd(['nm-connection-editor', 'cinnamon-settings network']);
        const defs = [
            {
                name: 'smooth-pro-tile-net', title: 'Mạng', sub: online ? s.netKind || 'Đã kết nối' : 'Không có mạng', on: online,
                glyph: c => (s.netWireless ? K.icon('network-wireless-signal-excellent-symbolic', 17, c) : K.glyph('ethernet', 19, c)),
                onClick: () => this._open(net),
            },
            {
                name: 'smooth-pro-tile-bt', title: 'Bluetooth', sub: btSub, on: bt.powered,
                glyph: c => K.glyph('bluetooth', 18, c),
                onClick: () => (bt.available ? a.btPower(!bt.powered) : a.openPanel('bluetooth')),
                onMore: () => a.openPanel('bluetooth'),
            },
            {
                name: 'smooth-pro-tile-sound', title: 'Âm thanh', sub: s.muted ? 'Đã tắt tiếng' : s.sinkName || 'Âm lượng', on: !s.muted,
                glyph: c => (s.muted ? K.icon('audio-volume-muted-symbolic', 17, c) : K.glyph('headphones', 18, c)),
                onClick: () => a.toggleMute(),
                onMore: () => this._open('cinnamon-settings sound'),
            },
            {
                name: 'smooth-pro-tile-power', title: 'Nguồn', sub: power.available ? power.name : 'Cài đặt nguồn', on: power.id === 'performance',
                glyph: c => K.icon('power-profile-balanced-symbolic', 17, c),
                onClick: () => (power.available ? a.nextPower() : this._open('cinnamon-settings power')),
                onMore: () => this._open('cinnamon-settings power'),
            },
        ];
        this._tiles.destroy_all_children();
        for (let r = 0; r < 2; r++) {
            const row = K.box({ spacing: GAP });
            defs.slice(r * 2, r * 2 + 2).forEach(d => row.add_child(this._tile(d)));
            this._tiles.add_child(row);
        }
    }

    // ---- sliders
    _setBrightness(info) {
        if (this._destroyed || !info) {
            return;
        }
        const s = this.K.slider({ width: IN, value: info.value, icon: 'display-brightness-symbolic', name: 'smooth-pro-brightness', onChange: (r, end) => info.set(r, end) });
        this._brightSlot.add_child(s.actor);
        this._brightSlot.show();
        this.ctx.host.relayout(this);
    }

    _volIcon(s) {
        return s.muted || s.volume <= 0.001 ? 'audio-volume-muted-symbolic'
            : s.volume < 0.34 ? 'audio-volume-low-symbolic' : s.volume < 0.67 ? 'audio-volume-medium-symbolic' : 'audio-volume-high-symbolic';
    }

    _buildVolume() {
        const K = this.K;
        const row = K.box({ spacing: GAP });
        this._vol = K.slider({ width: IN - 36 - GAP, icon: 'audio-volume-high-symbolic', name: 'smooth-pro-volume', onChange: r => this.ctx.actions.setVolume(r) });
        row.add_child(this._vol.actor);
        row.add_child(K.iconButton('down', {
            size: 36, iconSize: 15, name: 'smooth-pro-outputs', accessible: 'Chọn nơi phát âm thanh',
            onClick: () => {
                this._outputsOpen = !this._outputsOpen;
                this._buildOutputs();
                this.ctx.host.relayout(this);
            },
        }));
        this.actor.add_child(row);
    }

    _buildOutputs() {
        const list = this._outputsOpen && this.ctx.sys ? this.ctx.sys.outputs() : [];
        if (!this._changed('outputs', [this._outputsOpen, list])) {
            return false;
        }
        const K = this.K;
        this._outputs.destroy_all_children();
        this._outputs.visible = this._outputsOpen;
        if (this._outputsOpen && !list.length) {
            this._outputs.add_child(K.label('Không tìm thấy thiết bị phát', { size: 12.5, color: 'dim', style: 'height: 30px; padding: 0 12px;' }));
        }
        for (const o of list) {
            const r = K.box({ spacing: 10, style: 'height: 34px; padding: 0 12px;' });
            r.add_child(K.icon(o.on ? 'object-select-symbolic' : 'audio-speakers-symbolic', 14, o.on ? 'accent' : 'dim'));
            r.add_child(K.label(o.name, { size: 12.5, weight: o.on ? 600 : 400, expand: true }));
            this._outputs.add_child(K.button({ child: r, fill: true, style: `width: ${IN}px;`, radius: 10, press: 0.98, accessible: o.name, onClick: () => this.ctx.actions.setOutput(o.id) }));
        }
        return true;
    }

    // ---- toggles
    _toggle({ glyph, label, on, onClick, name, enabled = true }) {
        const K = this.K;
        const v = K.box({ vertical: true, spacing: 7 });
        v.add_child(glyph(on ? 'onAccent' : 'text'));
        v.add_child(K.label(label, { size: 10.8, color: on ? 'onAccent' : 'dim', xAlign: Clutter.ActorAlign.CENTER, style: `max-width: ${(IN - 3 * GAP) / 4 - 2}px;` }));
        const b = K.button({
            child: v, name, radius: 14, press: 0.93, accessible: label, onClick: enabled ? onClick : null,
            style: `width: ${(IN - 3 * GAP) / 4}px; height: 64px; background-color: ${on ? K.c('accent') : K.c('card')};`,
            hover: on ? '' : `background-color: ${K.c('track')};`,
        });
        b.reactive = enabled;
        b.opacity = enabled ? 255 : 110;
        return b;
    }

    _later(cmd) {
        this.ctx.host.close();
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, LATER_MS, () => {
            spawn(cmd);
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildToggles(vm) {
        const d = (this.ctx.store && this.ctx.store.data) || {};
        const t = vm.timer || {};
        const st = {
            quiet: !!d.quiet, focus: !!(t.running && t.focus), dark: !!this.ctx.pal.dark,
            night: this._night ? this._night.get_boolean('night-light-enabled') : false, snap: d.snapEnabled !== false,
        };
        if (!this._changed('toggles', st)) {
            return;
        }
        const K = this.K;
        const a = this.ctx.actions;
        const icon = name => c => K.icon(name, 18, c);
        const glyph = name => c => K.glyph(name, 20, c);
        const defs = [
            { glyph: glyph('bell'), label: 'Im lặng', on: st.quiet, name: 'smooth-pro-toggle-quiet', onClick: () => a.toggleQuiet() },
            { glyph: glyph('target'), label: 'Tập trung', on: st.focus, name: 'smooth-pro-toggle-focus', onClick: () => (st.focus ? a.cancelTimer() : a.startTimer(25, { focus: true })) },
            { glyph: glyph('brush'), label: 'Tối', on: st.dark, name: 'smooth-pro-toggle-theme', onClick: () => a.toggleTheme() },
            { glyph: icon('camera-photo-symbolic'), label: 'Chụp màn hình', on: false, name: 'smooth-pro-toggle-shot', enabled: !!this._shot, onClick: () => this._later(this._shot) },
            { glyph: icon('color-select-symbolic'), label: 'Chọn màu', on: false, name: 'smooth-pro-toggle-pick', enabled: !!this._pick, onClick: () => this._later(this._pick) },
            {
                glyph: icon('night-light-symbolic'), label: 'Ánh sáng đêm', on: st.night, name: 'smooth-pro-toggle-night', enabled: !!this._night,
                onClick: () => {
                    this._night.set_boolean('night-light-enabled', !st.night);
                    this._buildToggles(this.ctx.vm());
                },
            },
            { glyph: glyph('grid'), label: 'Chia màn hình', on: st.snap, name: 'smooth-pro-toggle-snap', onClick: () => a.toggleSnap() },
            { glyph: glyph('accessibility'), label: 'Trợ năng', on: false, name: 'smooth-pro-toggle-a11y', onClick: () => this._open('cinnamon-settings accessibility') },
        ];
        this._toggles.destroy_all_children();
        for (let r = 0; r < 2; r++) {
            const row = K.box({ spacing: GAP });
            defs.slice(r * 4, r * 4 + 4).forEach(x => row.add_child(this._toggle(x)));
            this._toggles.add_child(row);
        }
    }

    _footer() {
        const K = this.K;
        const foot = K.box({ spacing: 2, style: 'height: 34px; margin-top: 4px;' });
        foot.add_child(K.spacer(0, 0, true));
        const act = (icon, label, onClick, name) => foot.add_child(K.iconButton(icon, { size: 34, iconSize: 16, accessible: label, onClick, name }));
        act('more', 'Tiện ích mở rộng', () => this._open('cinnamon-settings extensions'));
        act('view-pin-symbolic', 'Ghim hoặc tự ẩn thanh', () => this.ctx.actions.toggleAutohide(), 'smooth-pro-pin');
        act('system-lock-screen-symbolic', 'Khóa', () => this._open('cinnamon-screensaver-command --lock'));
        act('gear', 'Cài đặt', () => this._open('cinnamon-settings'));
        act('system-shutdown-symbolic', 'Nguồn', () => this._open('cinnamon-session-quit --power-off'));
        return foot;
    }

    refresh(vm) {
        const s = vm.sys || {};
        if (!this._vol.actor._spDragId) {
            this._vol.set(s.muted ? 0 : s.volume);
        }
        this._vol.setIcon(this._volIcon(s));
        this._buildTiles(vm);
        this._buildToggles(vm);
        if (this._outputsOpen && this._buildOutputs()) {
            this.ctx.host.relayout(this);
        }
    }

    destroy() {
        this._destroyed = true;
        this.actor.destroy();
    }
}

module.exports = { build: ctx => new QuickView(ctx), W };
