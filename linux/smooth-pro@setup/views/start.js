'use strict';
// Start: search, Pinned, Recent, All apps, account footer. Typing filters instantly; Enter launches the first.

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const { spawn } = require('./views/kit');
const { filterApps } = require('./logic');

const W = 588;
const PAD = 18;
const IN = W - 2 * PAD; // 552
const COLS = 6;
const TILE_W = 92;
const TILE_H = 80;
const ICON = 36;
const MAX_H = 760;
const RECENT = 6;

function displayName() {
    const real = GLib.get_real_name();
    return real && real !== 'Unknown' ? real : GLib.get_user_name();
}

// Room left for the scrolling list inside a panel of at most MAX_H (less on low screens).
function listHeight(screenH) {
    return Math.min(MAX_H, screenH - 90) - 2 * PAD - 44 - 10 - 10 - 40;
}

class StartView {
    constructor(ctx) {
        this.ctx = ctx;
        const K = (this.K = ctx.kit);
        this._idle = 0;
        this._apps = ctx.host.apps();
        this._pins = ctx.host.pinnedApps();
        this._recent = ctx.host.recentFiles();

        this.actor = K.box({ vertical: true, name: 'smooth-pro-start-panel', style: `width: ${IN}px; padding: ${PAD}px ${PAD}px 12px ${PAD}px;` });
        const f = K.field({
            hint: 'Tìm app, tệp và nội dung trên web',
            icon: 'system-search-symbolic',
            size: 14,
            height: 44,
            radius: 12,
            width: IN - 28,
            name: 'smooth-pro-search',
            onChange: text => this._render(text),
            onActivate: text => {
                const q = String(text).trim();
                const first = q && filterApps(this._apps, q)[0];
                if (first) {
                    this._launch(first.app);
                } else if (q) {
                    this._web(q);
                }
            },
        });
        this._entry = f.entry;
        this.actor.add_child(f.actor);

        const listH = listHeight(Main.layoutManager.primaryMonitor.height / K.S);
        this._body = K.box({ vertical: true, style: `width: ${IN}px;` });
        this._scroll = K.scroll(this._body, { height: listH });
        this._scroll.style += 'margin-top: 10px; margin-bottom: 10px;';
        this._scroll.add_style_class_name('vfade');
        this._scroll.set_style(`${this._scroll.style} -st-vfade-offset: 34px;`);
        this.actor.add_child(this._scroll);

        this.actor.add_child(this._footer());
        this._render('');
    }

    get focusActor() {
        return this._entry;
    }

    _web(q) {
        this.ctx.host.close();
        Gio.AppInfo.launch_default_for_uri_async(`https://www.google.com/search?q=${encodeURIComponent(q)}`, null, null, null);
    }

    _launch(app) {
        this.ctx.host.close();
        if (this.ctx.actions.launchApp) {
            this.ctx.actions.launchApp(app);
            return;
        }
        try {
            app.open_new_window(-1);
        } catch (_e) {
            try {
                app.activate();
            } catch (e) {
                global.logError(e);
            }
        }
    }

    _header(text) {
        return this.K.label(text, { size: 13, weight: 500, color: 'dim', style: 'height: 30px; padding: 0 6px; margin-top: 4px;' });
    }

    _tile(entry) {
        const K = this.K;
        const v = K.box({ vertical: true, spacing: 7 });
        const ic = K.appIcon(entry.app, ICON);
        ic.x_align = Clutter.ActorAlign.CENTER;
        v.add_child(ic);
        v.add_child(K.label(entry.name, { size: 12.5, xAlign: Clutter.ActorAlign.CENTER, style: `max-width: ${TILE_W - 12}px;` }));
        return K.button({
            child: v,
            styleClass: 'sp-app-tile',
            style: `width: ${TILE_W - 4}px; height: ${TILE_H - 4}px; margin: 2px;`,
            hover: `background-color: ${K.c('glow')};`,
            radius: 14,
            press: 0.92,
            accessible: entry.name,
            onClick: () => this._launch(entry.app),
        });
    }

    _grid(entries, into) {
        let row = null;
        entries.forEach((e, i) => {
            if (i % COLS === 0) {
                row = this.K.box({});
                into.add_child(row);
            }
            row.add_child(this._tile(e));
        });
    }

    _recentRow(items) {
        const K = this.K;
        const row = K.box({});
        for (const it of items) {
            const b = K.box({ spacing: 12, style: 'height: 38px; padding: 0 10px;' });
            let gicon = null;
            try {
                gicon = it.mime ? Gio.content_type_get_icon(it.mime) : null;
            } catch (_e) {
                gicon = null;
            }
            b.add_child(gicon ? K.icon(null, 24, 'text', { gicon }) : K.icon('text-x-generic', 24, 'text'));
            b.add_child(K.label(it.name, { size: 13, expand: true }));
            row.add_child(K.button({
                child: b,
                fill: true,
                style: `width: ${IN / 2 - 4}px; margin: 2px;`,
                radius: 12,
                press: 0.97,
                accessible: it.name,
                onClick: () => {
                    this.ctx.host.close();
                    try {
                        Gio.AppInfo.launch_default_for_uri_async(it.uri, null, null, (_o, res) => {
                            try {
                                Gio.AppInfo.launch_default_for_uri_finish(res);
                            } catch (e) {
                                global.logError(`smooth-pro: open ${it.uri}: ${e.message}`);
                            }
                        });
                    } catch (e) {
                        global.logError(e);
                    }
                },
            }));
        }
        return row;
    }

    _cancelIdle() {
        if (this._idle) {
            GLib.Source.remove(this._idle);
            this._idle = 0;
        }
    }

    _render(query) {
        const K = this.K;
        this._cancelIdle();
        this._body.destroy_all_children();
        const q = String(query || '').trim();
        if (q) {
            const hits = filterApps(this._apps, q).slice(0, 36);
            this._body.add_child(this._header('Kết quả tìm kiếm'));
            if (!hits.length) {
                this._body.add_child(K.empty('target', 'Không có app nào khớp', 'Nhấn Enter để tìm trên web', 220));
            } else {
                this._grid(hits, this._body);
            }
            return;
        }
        this._body.add_child(this._header('Đã ghim'));
        if (!this._pins.length) {
            this._body.add_child(K.label('Nhấp chuột phải vào ứng dụng để ghim vào đây', { size: 13, color: 'faint', style: `height: ${TILE_H}px; padding: 0 6px;` }));
        } else {
            this._grid(this._pins.slice(0, COLS * 3), this._body);
        }
        if (this._recent.length) {
            this._body.add_child(this._header('Gần đây'));
            const r = this._recent.slice(0, RECENT);
            for (let i = 0; i < r.length; i += 2) {
                this._body.add_child(this._recentRow(r.slice(i, i + 2)));
            }
        }
        this._body.add_child(this._header('Tất cả app'));
        const all = K.box({ vertical: true });
        this._body.add_child(all);
        const first = this._apps.slice(0, COLS * 5);
        this._grid(first, all);
        let at = first.length;
        // the rest arrives in idle chunks so the panel opens without a hitch
        const step = () => {
            if (at >= this._apps.length) {
                this._idle = 0;
                return GLib.SOURCE_REMOVE;
            }
            const chunk = this._apps.slice(at, at + COLS * 2);
            at += chunk.length;
            this._grid(chunk, all);
            return GLib.SOURCE_CONTINUE;
        };
        this._idle = GLib.timeout_add(GLib.PRIORITY_LOW, 30, step);
    }

    _footer() {
        const K = this.K;
        const name = displayName();
        const foot = K.box({ style: 'height: 40px;' });
        const me = K.box({ spacing: 10 });
        me.add_child(K.disc(K.label(name.charAt(0).toUpperCase(), { size: 13, weight: 600, color: 'onAccent' }), 28, { bg: 'accent' }));
        me.add_child(K.label(name.toUpperCase(), { size: 13, weight: 600 }));
        foot.add_child(K.button({
            child: me, style: 'padding: 0 8px 0 4px; height: 38px;', radius: 19, press: 0.97,
            onClick: () => { this.ctx.host.close(); spawn('cinnamon-settings user'); },
        }));
        foot.add_child(new St.Widget({ x_expand: true }));
        const act = (icon, label, cmd) => K.iconButton(icon, {
            size: 36, iconSize: 16, accessible: label,
            onClick: () => { this.ctx.host.close(); spawn(cmd); },
        });
        foot.add_child(act('gear', 'Cài đặt', 'cinnamon-settings'));
        foot.add_child(act('system-lock-screen-symbolic', 'Khóa', 'cinnamon-screensaver-command --lock'));
        foot.add_child(act('system-shutdown-symbolic', 'Nguồn', 'cinnamon-session-quit --power-off'));
        return foot;
    }

    refresh(_vm) {}

    destroy() {
        this._cancelIdle();
        this.actor.destroy();
    }
}

function build(ctx) {
    return new StartView(ctx);
}

module.exports = { build, listHeight, W };
