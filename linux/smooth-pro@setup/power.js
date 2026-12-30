'use strict';
// Power profile through power-profiles-daemon (what Cinnamon's own power applet uses).

const BUS = 'net.hadess.PowerProfiles';
const PATH = '/net/hadess/PowerProfiles';
const ORDER = ['power-saver', 'balanced', 'performance'];
const NAMES = { 'power-saver': 'Tiết kiệm', balanced: 'Cân bằng', performance: 'Hiệu năng' };

class PowerProfile {
    constructor(onChange) {
        const { Gio, GLib } = imports.gi;
        this._Gio = Gio;
        this._GLib = GLib;
        this._onChange = onChange;
        this._cancel = new Gio.Cancellable();
        this._destroyed = false;
        this._bus = null;
        this._sub = 0;
        this.data = { available: false, id: '', name: '' };
        Gio.bus_get(Gio.BusType.SYSTEM, this._cancel, (_o, res) => {
            try {
                this._bus = Gio.bus_get_finish(res);
            } catch (_e) {
                return;
            }
            if (this._destroyed) {
                return;
            }
            this._sub = this._bus.signal_subscribe(BUS, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
                PATH, null, Gio.DBusSignalFlags.NONE, () => this._load());
            this._load();
        });
    }

    _load() {
        this._bus.call(BUS, PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new this._GLib.Variant('(ss)', [BUS, 'ActiveProfile']), null, this._Gio.DBusCallFlags.NONE, 3000, this._cancel, (c, res) => {
                let id = '';
                try {
                    id = c.call_finish(res).recursiveUnpack()[0];
                } catch (_e) {
                    id = '';
                }
                if (!this._destroyed) {
                    this.data = { available: Boolean(id), id, name: NAMES[id] || id };
                    this._onChange();
                }
            });
    }

    next() {
        if (!this.data.available) {
            return;
        }
        const id = ORDER[(ORDER.indexOf(this.data.id) + 1) % ORDER.length];
        this._bus.call(BUS, PATH, 'org.freedesktop.DBus.Properties', 'Set',
            new this._GLib.Variant('(ssv)', [BUS, 'ActiveProfile', new this._GLib.Variant('s', id)]),
            null, this._Gio.DBusCallFlags.NONE, 3000, this._cancel, (c, res) => {
                try {
                    c.call_finish(res);
                } catch (e) {
                    global.logError(`smooth-pro: power profile: ${e.message}`);
                }
                if (!this._destroyed) {
                    this._load();
                }
            });
    }

    destroy() {
        this._destroyed = true;
        this._onChange = null;
        if (this._sub) {
            this._bus.signal_unsubscribe(this._sub);
            this._sub = 0;
        }
        this._cancel.cancel();
        this._bus = null;
    }
}

module.exports = { PowerProfile };
