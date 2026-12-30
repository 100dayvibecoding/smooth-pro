'use strict';
// Bluetooth adapter and paired devices from BlueZ, kept fresh by its signals (nothing is polled).

const BUS = 'org.bluez';
const ADAPTER = 'org.bluez.Adapter1';
const DEVICE = 'org.bluez.Device1';
const BATTERY = 'org.bluez.Battery1';

// GetManagedObjects (unpacked) -> {available, powered, adapter, devices}; pure.
function readObjects(objs) {
    const paths = Object.keys(objs || {});
    const adapter = paths.find(p => objs[p][ADAPTER]) || null;
    const devices = paths.filter(p => objs[p][DEVICE]).map(p => {
        const d = objs[p][DEVICE];
        const b = objs[p][BATTERY];
        return {
            path: p,
            name: d.Alias || d.Name || d.Address || '?',
            icon: d.Icon || '',
            connected: Boolean(d.Connected),
            paired: Boolean(d.Paired),
            battery: b && Number.isFinite(b.Percentage) ? b.Percentage : null,
        };
    }).filter(d => d.paired || d.connected)
        .sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
    return { available: Boolean(adapter), powered: Boolean(adapter && objs[adapter][ADAPTER].Powered), adapter, devices };
}

class Bluetooth {
    constructor(onChange) {
        const { Gio, GLib } = imports.gi;
        this._Gio = Gio;
        this._GLib = GLib;
        this._onChange = onChange;
        this._cancel = new Gio.Cancellable();
        this._subs = [];
        this._bus = null;
        this._again = 0;
        this._destroyed = false;
        this.data = { available: false, powered: false, busy: false, adapter: null, devices: [] };
        Gio.bus_get(Gio.BusType.SYSTEM, this._cancel, (_o, res) => {
            try {
                this._bus = Gio.bus_get_finish(res);
            } catch (_e) {
                return;
            }
            if (this._destroyed) {
                return;
            }
            const on = (iface, member, arg0) => this._subs.push(this._bus.signal_subscribe(
                iface === 'org.freedesktop.DBus' ? 'org.freedesktop.DBus' : BUS, iface, member, null, arg0 || null,
                Gio.DBusSignalFlags.NONE, () => this._soon()));
            on('org.freedesktop.DBus.ObjectManager', null);
            on('org.freedesktop.DBus.Properties', 'PropertiesChanged');
            on('org.freedesktop.DBus', 'NameOwnerChanged', BUS);
            this._load();
        });
    }

    _soon() {
        if (this._again || this._destroyed) {
            return;
        }
        this._again = this._GLib.timeout_add(this._GLib.PRIORITY_DEFAULT, 150, () => {
            this._again = 0;
            this._load();
            return this._GLib.SOURCE_REMOVE;
        });
    }

    _call(path, iface, method, args, done, timeout = 5000) {
        if (!this._bus) {
            return;
        }
        this._bus.call(BUS, path, iface, method, args, null, this._Gio.DBusCallFlags.NO_AUTO_START, timeout, this._cancel, (c, res) => {
            let out = null;
            let err = null;
            try {
                out = c.call_finish(res);
            } catch (e) {
                err = e;
            }
            if (!this._destroyed) {
                done(out, err);
            }
        });
    }

    _load() {
        this._call('/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects', null, out => {
            const objs = out ? out.recursiveUnpack()[0] : {};
            this._put(readObjects(objs));
        });
    }

    _put(part) {
        this.data = { ...this.data, ...part };
        if (this._onChange) {
            this._onChange();
        }
    }

    setPowered(on) {
        if (!this.data.adapter) {
            return;
        }
        const v = new this._GLib.Variant('(ssv)', [ADAPTER, 'Powered', new this._GLib.Variant('b', Boolean(on))]);
        this._call(this.data.adapter, 'org.freedesktop.DBus.Properties', 'Set', v, () => this._soon());
    }

    toggleDevice(path) {
        const d = this.data.devices.find(x => x.path === path);
        if (!d || this.data.busy) {
            return;
        }
        this._put({ busy: path });
        this._call(path, DEVICE, d.connected ? 'Disconnect' : 'Connect', null, () => {
            this._put({ busy: false });
            this._soon();
        }, 25000);
    }

    destroy() {
        this._destroyed = true;
        this._onChange = null;
        if (this._again) {
            this._GLib.Source.remove(this._again);
            this._again = 0;
        }
        for (const id of this._subs) {
            this._bus.signal_unsubscribe(id);
        }
        this._subs = [];
        this._cancel.cancel();
        this._bus = null;
    }
}

module.exports = { Bluetooth, readObjects };
