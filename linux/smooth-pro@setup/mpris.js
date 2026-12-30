'use strict';

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const { pickPlayer } = require('./logic');

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const DBUS_NAME = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const DBUS_TIMEOUT_MS = 2000;

function extractArtist(raw) {
    if (Array.isArray(raw)) {
        return raw.filter(s => typeof s === 'string' && s.length > 0).join(', ');
    }
    return typeof raw === 'string' ? raw : '';
}

function normalizeMetadata(meta) {
    if (!meta || typeof meta !== 'object') {
        return { title: '', artist: '', lengthSec: 0, artUrl: '', trackId: '' };
    }
    const title = typeof meta['xesam:title'] === 'string' ? meta['xesam:title'] : '';
    const artist = extractArtist(meta['xesam:artist']);
    const rawLen = meta['mpris:length'];
    const lengthSec = typeof rawLen === 'number' && rawLen > 0 ? rawLen / 1e6 : 0;
    const rawArt = meta['mpris:artUrl'];
    const artUrl = typeof rawArt === 'string' && rawArt.startsWith('file://') ? rawArt : '';
    const trackId = typeof meta['mpris:trackid'] === 'string' ? meta['mpris:trackid'] : '';
    return { title, artist, lengthSec, artUrl, trackId };
}

class MprisWatcher {
    constructor(onChange) {
        this._onChange = onChange;
        this._players = new Map();
        this._subIds = [];
        this._retryTimers = new Set();
        this._cancellable = new Gio.Cancellable();
        this._destroyed = false;
    }

    start() {
        const bus = Gio.DBus.session;
        this._subIds.push(bus.signal_subscribe(
            DBUS_NAME, DBUS_NAME, 'NameOwnerChanged', DBUS_PATH, null,
            Gio.DBusSignalFlags.NONE, (...args) => this._onNameOwnerChanged(...args)
        ));
        this._subIds.push(bus.signal_subscribe(
            null, PROPS_IFACE, 'PropertiesChanged', MPRIS_PATH, PLAYER_IFACE,
            Gio.DBusSignalFlags.NONE, (...args) => this._onPropertiesChanged(...args)
        ));
        this._subIds.push(bus.signal_subscribe(
            null, PLAYER_IFACE, 'Seeked', MPRIS_PATH, null,
            Gio.DBusSignalFlags.NONE, (...args) => this._onSeeked(...args)
        ));
        this._listInitialPlayers();
    }

    _isStale() {
        return this._destroyed || this._cancellable.is_cancelled();
    }

    _callAsync(busName, path, iface, method, params, replyType, cb) {
        Gio.DBus.session.call(
            busName, path, iface, method, params, replyType,
            Gio.DBusCallFlags.NONE, DBUS_TIMEOUT_MS, this._cancellable,
            (conn, res) => {
                if (this._isStale()) {
                    return;
                }
                try {
                    const out = conn.call_finish(res);
                    if (cb) {
                        cb(out, null);
                    }
                } catch (e) {
                    if (cb && (!e.matches || !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))) {
                        cb(null, e);
                    }
                }
            }
        );
    }

    _listInitialPlayers() {
        this._callAsync(
            DBUS_NAME, DBUS_PATH, DBUS_NAME, 'ListNames',
            null, new GLib.VariantType('(as)'),
            (out) => {
                if (!out) {
                    return;
                }
                const names = out.recursiveUnpack()[0] || [];
                for (const name of names) {
                    if (name.startsWith(MPRIS_PREFIX)) {
                        this._resolveOwner(name);
                    }
                }
            }
        );
    }

    _resolveOwner(busName) {
        this._callAsync(
            DBUS_NAME, DBUS_PATH, DBUS_NAME, 'GetNameOwner',
            new GLib.Variant('(s)', [busName]), new GLib.VariantType('(s)'),
            (out) => {
                if (!out) {
                    return;
                }
                const owner = out.recursiveUnpack()[0];
                if (owner) {
                    this._addPlayer(busName, owner);
                }
            }
        );
    }

    _onNameOwnerChanged(_conn, _sender, _path, _iface, _sig, params) {
        if (this._isStale()) {
            return;
        }
        const [name, , newOwner] = params.recursiveUnpack();
        if (!name || !name.startsWith(MPRIS_PREFIX)) {
            return;
        }
        if (newOwner) {
            this._addPlayer(name, newOwner);
        } else if (this._players.delete(name)) {
            this._emit();
        }
    }

    _addPlayer(busName, owner) {
        const existing = this._players.get(busName);
        const player = existing || {
            busName,
            owner,
            status: 'Stopped',
            title: '',
            artist: '',
            artUrl: '',
            trackId: '',
            lengthSec: 0,
            positionSec: 0,
        };
        player.owner = owner;
        this._players.set(busName, player);
        this._fetchAllProps(busName, false);
    }

    _fetchAllProps(busName, isRetry) {
        this._callAsync(
            busName, MPRIS_PATH, PROPS_IFACE, 'GetAll',
            new GLib.Variant('(s)', [PLAYER_IFACE]), new GLib.VariantType('(a{sv})'),
            (out, err) => {
                if (err) {
                    if (!isRetry && this._players.has(busName)) {
                        this._scheduleRetry(busName);
                    }
                    return;
                }
                const player = this._players.get(busName);
                if (!player || !out) {
                    return;
                }
                this._applyProps(player, out.recursiveUnpack()[0]);
                this._emit();
            }
        );
    }

    _scheduleRetry(busName) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._retryTimers.delete(id);
            if (!this._isStale() && this._players.has(busName)) {
                this._fetchAllProps(busName, true);
            }
            return GLib.SOURCE_REMOVE;
        });
        this._retryTimers.add(id);
    }

    _findBySender(sender) {
        for (const player of this._players.values()) {
            if (player.owner === sender || player.busName === sender) {
                return player;
            }
        }
        return null;
    }

    _onPropertiesChanged(_conn, sender, _path, _iface, _sig, params) {
        if (this._isStale()) {
            return;
        }
        const player = this._findBySender(sender);
        if (!player) {
            return;
        }
        const [iface, changed] = params.recursiveUnpack();
        if (iface !== PLAYER_IFACE || !changed) {
            return;
        }
        this._applyProps(player, changed);
        this._emit();
    }

    _onSeeked(_conn, sender, _path, _iface, _sig, params) {
        if (this._isStale()) {
            return;
        }
        const player = this._findBySender(sender);
        if (!player) {
            return;
        }
        const posUs = params.recursiveUnpack()[0];
        if (typeof posUs === 'number') {
            player.positionSec = Math.max(0, posUs / 1e6);
            this._emit();
        }
    }

    _applyProps(player, props) {
        if (typeof props.PlaybackStatus === 'string') {
            player.status = props.PlaybackStatus;
        }
        if (props.Metadata && typeof props.Metadata === 'object') {
            const meta = normalizeMetadata(props.Metadata);
            player.title = meta.title;
            player.artist = meta.artist;
            player.lengthSec = meta.lengthSec;
            player.artUrl = meta.artUrl;
            player.trackId = meta.trackId;
        }
        if (typeof props.Position === 'number') {
            player.positionSec = Math.max(0, props.Position / 1e6);
        }
    }

    getActivePlayer() {
        return pickPlayer(Array.from(this._players.values()));
    }

    pollPosition() {
        const player = this.getActivePlayer();
        if (!player || player.status !== 'Playing') {
            return;
        }
        const busName = player.busName;
        this._callAsync(
            busName, MPRIS_PATH, PROPS_IFACE, 'Get',
            new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']),
            new GLib.VariantType('(v)'),
            (out) => {
                const target = this._players.get(busName);
                if (!target || !out) {
                    return;
                }
                const posUs = out.recursiveUnpack()[0];
                if (typeof posUs === 'number') {
                    target.positionSec = Math.max(0, posUs / 1e6);
                    this._emit();
                }
            }
        );
    }

    _invokePlayerMethod(method, params = null) {
        const player = this.getActivePlayer();
        if (!player) {
            return;
        }
        this._callAsync(player.busName, MPRIS_PATH, PLAYER_IFACE, method, params, null, null);
    }

    playPause() {
        this._invokePlayerMethod('PlayPause');
    }

    next() {
        this._invokePlayerMethod('Next');
    }

    previous() {
        this._invokePlayerMethod('Previous');
    }

    seekToRatio(ratio) {
        const player = this.getActivePlayer();
        if (!player || !player.trackId || !player.lengthSec) {
            return;
        }
        const posUs = Math.round(Math.max(0, Math.min(1, ratio)) * player.lengthSec * 1e6);
        this._invokePlayerMethod('SetPosition', new GLib.Variant('(ox)', [player.trackId, posUs]));
    }

    _emit() {
        if (!this._destroyed && this._onChange) {
            this._onChange(this.getActivePlayer());
        }
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        for (const id of this._retryTimers) {
            GLib.Source.remove(id);
        }
        this._retryTimers.clear();
        for (const id of this._subIds) {
            Gio.DBus.session.signal_unsubscribe(id);
        }
        this._subIds = [];
        this._players.clear();
        this._onChange = null;
    }
}

module.exports = { MprisWatcher };
