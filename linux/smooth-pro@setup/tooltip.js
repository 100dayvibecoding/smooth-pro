'use strict';
// One small glass label above the hovered item.

const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const Main = imports.ui.main;
const M = require('./motion');
const Pal = require('./palette');

const DELAY_MS = 500;

class Tooltip {
    constructor(palette) {
        this._pal = palette;
        this._id = 0;
        this._owner = null;
        this.actor = new St.Label({ name: 'smooth-pro-tooltip', reactive: false, visible: false, opacity: 0 });
        this.actor.clutter_text.y_align = Clutter.ActorAlign.CENTER;
        Main.uiGroup.add_child(this.actor);
        this.setPalette(palette);
    }

    setPalette(p) {
        this._pal = p;
        this.actor.set_style(`font-family: Inter, sans-serif; font-size: 11.5px; color: ${Pal.css(p.text)}; padding: 6px 10px; `
            + `border-radius: 10px; background-color: ${Pal.css(p.solid)}; border: 1px solid ${Pal.css(p.line)};`);
    }

    // Show `text` above `actor` unless the pointer leaves it first.
    arm(actor, text) {
        this.hide();
        if (!text) {
            return;
        }
        this._owner = actor;
        this._id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DELAY_MS, () => {
            this._id = 0;
            if (actor.mapped) {
                this._show(actor, text);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _show(actor, text) {
        const t = this.actor;
        t.set_text(text);
        t.show();
        const [x, y] = actor.get_transformed_position();
        const [w] = actor.get_transformed_size();
        const [, tw] = t.get_preferred_width(-1);
        const [, th] = t.get_preferred_height(-1);
        const m = Main.layoutManager.primaryMonitor;
        const tx = Math.max(m.x + 8, Math.min(m.x + m.width - 8 - tw, x + w / 2 - tw / 2));
        t.set_position(Math.round(tx), Math.round(y - th - 8));
        Main.uiGroup.set_child_above_sibling(t, null);
        M.fadeTo(t, 255, 100);
    }

    hide(actor) {
        if (actor && actor !== this._owner) {
            return;
        }
        this._owner = null;
        if (this._id) {
            GLib.Source.remove(this._id);
            this._id = 0;
        }
        if (this.actor.visible) {
            M.fadeTo(this.actor, 0, 80, { onDone: () => this.actor && this.actor.hide() });
        }
    }

    destroy() {
        if (this._id) {
            GLib.Source.remove(this._id);
            this._id = 0;
        }
        M.cancel(this.actor);
        this.actor.destroy();
        this.actor = null;
    }
}

module.exports = { Tooltip };
