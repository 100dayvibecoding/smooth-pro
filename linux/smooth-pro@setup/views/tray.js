'use strict';
// All tray icons in a grid; clicks go to the app that owns the icon.

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const { helpers } = require('./barparts');
const { Tooltip } = require('./tooltip');
const { defer } = require('./views/kit');

const CELL = 40;
const COLS = 5;
const PAD = 8;

class TrayView {
    constructor(ctx) {
        this.ctx = ctx;
        this.K = ctx.kit;
        this._tip = new Tooltip(ctx.pal);
        this._sig = '';
        this.actor = this.K.box({ vertical: true, name: 'smooth-pro-tray-panel', style: `padding: ${PAD}px;` });
        this._build(ctx.vm().tray || []);
    }

    _cell(item) {
        const K = this.K;
        const icon = new St.Icon({ icon_size: 18, style: `color: ${K.c('text')};`, ...helpers.trayIconProps(item) });
        const b = K.button({
            child: icon, style: `width: ${CELL}px; height: ${CELL}px;`, hover: `background-color: ${K.c('track')};`,
            radius: 10, press: 0.9, accessible: item.name, name: `smooth-pro-tray-${item.id}`,
        });
        b.set_button_mask(St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE);
        b.connect('clicked', (_b, button) => {
            const [x, y] = b.get_transformed_position();
            const time = global.get_current_time();
            this._tip.hide();
            // The app opens its menu itself: get out of its way first.
            defer(() => {
                this.ctx.host.close();
                this.ctx.actions.trayClick(item.id, button, x, y, time);
            });
        });
        b.connect('notify::hover', () => (b.hover ? this._tip.arm(b, item.name) : this._tip.hide(b)));
        return b;
    }

    _build(items) {
        const sig = JSON.stringify(items);
        if (sig === this._sig) {
            return false;
        }
        this._sig = sig;
        this._tip.hide();
        this.actor.destroy_all_children();
        let row = null;
        items.forEach((it, i) => {
            if (i % COLS === 0) {
                row = this.K.box({});
                this.actor.add_child(row);
            }
            row.add_child(this._cell(it));
        });
        if (!items.length) {
            this.actor.add_child(this.K.label('Không có biểu tượng nào', { size: 12.5, color: 'dim', style: `height: ${CELL}px; padding: 0 12px;`, xAlign: Clutter.ActorAlign.CENTER }));
        }
        return true;
    }

    refresh(vm) {
        if (this._build(vm.tray || [])) {
            this.ctx.host.relayout(this);
        }
    }

    destroy() {
        this._tip.destroy();
        this.actor.destroy();
    }
}

module.exports = { build: ctx => new TrayView(ctx) };
