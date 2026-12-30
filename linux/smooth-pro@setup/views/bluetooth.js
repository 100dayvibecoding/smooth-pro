'use strict';
// Bluetooth: power switch and paired devices; a click connects or disconnects.

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const M = require('./motion');
const { spawn, firstCmd } = require('./views/kit');

const W = 390;
const H = 440;
const PAD = 18;
const IN = W - 2 * PAD;
const ROW = 48;

const GLYPH = { 'input-mouse': 'input-mouse-symbolic', 'input-keyboard': 'input-keyboard-symbolic', phone: 'phone-symbolic', computer: 'computer-symbolic', 'input-gaming': 'input-gaming-symbolic' };

class BluetoothView {
    constructor(ctx) {
        this.ctx = ctx;
        const K = (this.K = ctx.kit);
        this._sig = '';
        this.actor = K.box({ vertical: true, name: 'smooth-pro-bluetooth-panel', style: `width: ${IN}px; height: ${H - 2 * PAD}px; padding: ${PAD}px;` });
        const head = K.box({ spacing: 8, style: 'height: 32px; margin-bottom: 14px;' });
        head.add_child(K.iconButton('back', { size: 32, iconSize: 18, color: 'text', name: 'smooth-pro-bt-back', accessible: 'Quay lại', onClick: () => ctx.actions.openPanel('quick') }));
        head.add_child(K.label('Bluetooth', { size: 15, weight: 600, expand: true }));
        head.add_child(this._switch());
        this.actor.add_child(head);
        this._list = K.box({ vertical: true });
        const sv = K.scroll(this._list, { height: H - 2 * PAD - 46 - 48 });
        sv.style += 'margin-bottom: 12px;';
        this.actor.add_child(sv);
        const tool = firstCmd(['blueman-manager', 'blueberry', 'gnome-control-center bluetooth']);
        this.actor.add_child(K.textButton('Thiết bị', {
            icon: 'list-add-symbolic', height: 36, radius: 12, name: 'smooth-pro-bt-add',
            onClick: () => { ctx.host.close(); if (tool) { spawn(tool); } },
        }));
        this.refresh(ctx.vm());
    }

    _switch() {
        const K = this.K;
        const track = new St.Widget({ layout_manager: new Clutter.FixedLayout(), style: 'width: 42px; height: 24px;' });
        const knob = new St.Widget({ y: Math.round(3 * K.S) });
        track.add_child(knob);
        this._setSwitch = (on, animate) => {
            track.set_style(`width: 42px; height: 24px; border-radius: 12px; background-color: ${K.c(on ? 'accent' : 'track')};`);
            knob.set_style(`width: 18px; height: 18px; border-radius: 9px; background-color: ${on ? K.c('solid') : K.c('dim')};`);
            const x = (on ? 21 : 3) * K.S;
            M.springTo(knob, 'x', x, animate ? M.Motion.follow : null);
        };
        track.connect('destroy', () => M.cancel(knob));
        return K.button({
            child: track, hover: '', radius: 12, press: 0.95, name: 'smooth-pro-bt-switch', accessible: 'Bật/tắt Bluetooth', bloom: false,
            onClick: () => {
                const bt = this.ctx.vm().bt || {};
                if (bt.available) {
                    this._setSwitch(!bt.powered, true);
                    this.ctx.actions.btPower(!bt.powered);
                }
            },
        });
    }

    _row(d, busy) {
        const K = this.K;
        const row = K.box({ spacing: 12, style: `height: ${ROW}px; padding: 0 12px 0 10px;` });
        const color = d.connected ? 'accent' : 'dim';
        const glyph = GLYPH[d.icon] ? K.icon(GLYPH[d.icon], 17, color) : K.glyph('headphones', 19, color);
        const slot = K.bin(glyph, { style: 'width: 22px; height: 22px;', yAlign: Clutter.ActorAlign.CENTER, name: 'sp-disc' });
        glyph.name = 'sp-glyph';
        row.add_child(slot);
        const v = K.box({ vertical: true, expand: true, yAlign: Clutter.ActorAlign.CENTER, spacing: 1 });
        v.add_child(K.label(d.name, { size: 13, weight: 600 }));
        const state = busy === d.path ? (d.connected ? 'Đang ngắt…' : 'Đang kết nối…') : d.connected ? 'Đã kết nối' : 'Đã ghép nối';
        v.add_child(K.label(state, { size: 12, color: 'dim' }));
        row.add_child(v);
        if (d.connected && d.battery !== null) {
            row.add_child(K.label(`${d.battery}%`, { size: 12.5, color: 'dim' }));
        }
        return K.button({ child: row, fill: true, style: `width: ${IN}px;`, radius: 12, press: 0.98, accessible: `${d.name}, ${state}`, name: 'smooth-pro-bt-device', onClick: () => this.ctx.actions.btToggle(d.path) });
    }

    refresh(vm) {
        const bt = vm.bt || { devices: [] };
        const sig = JSON.stringify(bt);
        if (sig === this._sig) {
            return;
        }
        this._setSwitch(bt.powered, this._sig !== '');
        this._sig = sig;
        this._list.destroy_all_children();
        const height = H - 2 * PAD - 46 - 48 - 4;
        if (!bt.available) {
            this._list.add_child(this.K.empty('headphones', 'Không có Bluetooth', 'Máy này chưa có bộ thu nào hoạt động', height));
        } else if (!bt.powered) {
            this._list.add_child(this.K.empty('headphones', 'Bluetooth đang tắt', 'Bật công tắc để kết nối thiết bị', height));
        } else if (!bt.devices.length) {
            this._list.add_child(this.K.empty('headphones', 'Chưa có thiết bị', 'Bấm Thiết bị để ghép nối', height));
        } else {
            for (const d of bt.devices) {
                this._list.add_child(this._row(d, bt.busy));
            }
        }
    }

    destroy() {
        this.actor.destroy();
    }
}

module.exports = { build: ctx => new BluetoothView(ctx) };
