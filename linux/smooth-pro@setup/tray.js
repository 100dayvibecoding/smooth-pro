'use strict';
// Status icons of running apps, through the same XApp monitor Cinnamon's own tray applet uses.

const BOTTOM = 3; // Gtk.PositionType.BOTTOM: menus grow up from the bar

class Tray {
    constructor(onChange) {
        this._onChange = onChange;
        this._icons = new Map(); // id -> {proxy, sig}
        this._sigs = [];
        this._seq = 0;
        this._monitor = null;
        const { XApp } = imports.gi;
        this._monitor = new XApp.StatusIconMonitor();
        this._sigs.push(this._monitor.connect('icon-added', (_m, proxy) => this._add(proxy)));
        this._sigs.push(this._monitor.connect('icon-removed', (_m, proxy) => this._remove(proxy)));
        for (const p of this._monitor.list_icons() || []) {
            this._add(p);
        }
    }

    _idOf(proxy) {
        for (const [id, e] of this._icons) {
            if (e.proxy === proxy) {
                return id;
            }
        }
        return null;
    }

    _add(proxy) {
        if (this._idOf(proxy)) {
            return;
        }
        const sig = proxy.connect('g-properties-changed', () => this._emit());
        this._icons.set(`t${++this._seq}`, { proxy, sig });
        this._emit();
    }

    _remove(proxy) {
        const id = this._idOf(proxy);
        if (id) {
            proxy.disconnect(this._icons.get(id).sig);
            this._icons.delete(id);
            this._emit();
        }
    }

    get items() {
        const out = [];
        for (const [id, { proxy }] of this._icons) {
            if (proxy.visible === false || !proxy.icon_name) {
                continue;
            }
            const plain = String(proxy.tooltip_text || '').replace(/<[^>]*>/g, '').split('\n')[0].trim();
            out.push({ id, name: plain || proxy.name || '', iconName: proxy.icon_name, isSymbolic: proxy.icon_name.includes('-symbolic') });
        }
        return out.sort((a, b) => Number(a.isSymbolic) - Number(b.isSymbolic));
    }

    _emit() {
        if (this._onChange) {
            this._onChange();
        }
    }

    press(id, button, x, y, time) {
        const e = this._icons.get(id);
        if (e) {
            e.proxy.call_button_press(Math.round(x), Math.round(y), button, time, BOTTOM, null, null);
        }
    }

    release(id, button, x, y, time) {
        const e = this._icons.get(id);
        if (e) {
            e.proxy.call_button_release(Math.round(x), Math.round(y), button, time, BOTTOM, null, null);
        }
    }

    destroy() {
        this._onChange = null;
        for (const { proxy, sig } of this._icons.values()) {
            proxy.disconnect(sig);
        }
        this._icons.clear();
        for (const s of this._sigs) {
            this._monitor.disconnect(s);
        }
        this._sigs = [];
        this._monitor = null;
    }
}

module.exports = { Tray };
