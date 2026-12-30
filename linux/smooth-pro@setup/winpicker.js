'use strict';

const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Pango = imports.gi.Pango;
const St = imports.gi.St;
const Main = imports.ui.main;
const { Glass } = require('./glass');
const M = require('./motion');
const Pal = require('./palette');

const PICKER_W = 296;
const GAP_PX = 10;
const LEAVE_MS = 280;

function cssOf(c, a) {
    return Pal.css(c, a);
}

function workAreaForPrimary() {
    const idx = Main.layoutManager.primaryIndex;
    const ws = global.workspace_manager && global.workspace_manager.get_active_workspace();
    if (ws && ws.get_work_area_for_monitor) {
        return ws.get_work_area_for_monitor(idx);
    }
    return Main.layoutManager.primaryMonitor || { x: 0, y: 0, width: 1280, height: 720 };
}

class WindowPicker {
    constructor({ palette, backdrop, onNewWindow }) {
        this._pal = palette;
        this._backdrop = backdrop || null;
        this._onNewWindow = onNewWindow || null;
        this._glass = null;
        this._appId = null;
        this._leaveId = 0;
        this._escId = 0;
        this._inside = false;
        this._destroyed = false;
    }

    get openAppId() {
        return this._glass ? this._appId : null;
    }

    setPalette(pal) {
        this._pal = pal;
        if (this._glass) {
            this._glass.setPalette(pal);
        }
    }

    setBackdrop(info) {
        this._backdrop = info || null;
        if (this._glass) {
            this._glass.setBackdrop(this._backdrop);
        }
    }

    show(app, windows, anchorRect) {
        if (this._destroyed || !app || !Array.isArray(windows) || windows.length === 0) {
            this.hide(true);
            return;
        }
        this._cancelLeave();
        const same = this._glass && this._appId === (app.get_id ? app.get_id() : null);
        this.hide(true);

        const p = this._pal;
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        this._appId = app.get_id ? app.get_id() : 'app';
        const glass = new Glass({
            name: 'smooth-pro-win-picker',
            kind: 'panel',
            palette: p,
            backdrop: this._backdrop,
            reactive: true,
        });
        this._glass = glass;

        const root = new St.BoxLayout({
            vertical: true,
            style: `width: ${PICKER_W}px; padding: 12px; spacing: 6px;`,
            reactive: true,
        });

        // Header: icon + app name + window count + "+" new window button
        const hdr = new St.BoxLayout({ style: 'spacing: 8px; padding: 2px 4px 6px 4px;' });
        try {
            const ic = app.create_icon_texture(18);
            if (ic) {
                ic.y_align = Clutter.ActorAlign.CENTER;
                hdr.add_child(ic);
            }
        } catch (_e) {
            // Optional icon.
        }
        const appName = (app.get_name && app.get_name()) || this._appId;
        const hdrTitle = new St.Label({
            text: `${appName} (${windows.length})`,
            style: `color: ${cssOf(p.text)}; font-size: 12.5px; font-weight: 600;`,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        hdrTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        hdr.add_child(hdrTitle);

        const addBtn = new St.Button({
            name: 'smooth-pro-win-picker-new',
            label: '+',
            reactive: true,
            track_hover: true,
            style: `width: 24px; height: 24px; border-radius: 12px; background-color: ${cssOf(p.track)}; color: ${cssOf(p.text)}; font-size: 14px; font-weight: 600;`,
        });
        addBtn.connect('clicked', () => {
            this.hide(false);
            if (this._onNewWindow) {
                this._onNewWindow(app);
            }
        });
        hdr.add_child(addBtn);
        root.add_child(hdr);

        const focusWin = global.display ? global.display.focus_window : null;
        windows.forEach((win, idx) => {
            const isFocused = Boolean(focusWin && win === focusWin && !win.minimized);
            const rawTitle = (win.get_title && win.get_title()) || `${appName} #${idx + 1}`;
            const rowWrap = new St.BoxLayout({
                name: `smooth-pro-win-row-${idx}`,
                style: `spacing: 8px; padding: 8px 10px; border-radius: 12px; background-color: ${cssOf(isFocused ? p.raised : p.card)};`,
                reactive: true,
            });
            const bar = new St.Widget({
                width: 3,
                height: 18,
                y_align: Clutter.ActorAlign.CENTER,
                style: `border-radius: 2px; background-color: ${cssOf(isFocused ? p.accent : p.track)};`,
            });
            rowWrap.add_child(bar);

            const txtBox = new St.BoxLayout({ vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
            const lbl = new St.Label({
                text: rawTitle,
                style: `color: ${cssOf(p.text)}; font-size: 12.5px; font-weight: ${isFocused ? 600 : 400};`,
            });
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            lbl.clutter_text.single_line_mode = true;
            txtBox.add_child(lbl);
            if (win.minimized) {
                txtBox.add_child(new St.Label({
                    text: 'Đang thu nhỏ',
                    style: `color: ${cssOf(p.dim)}; font-size: 11px;`,
                }));
            }
            const pickBtn = new St.Button({
                child: txtBox,
                x_expand: true,
                x_align: St.Align.START,
                y_align: St.Align.MIDDLE,
                reactive: true,
                track_hover: true,
                style: 'padding: 0; background-color: transparent;',
            });
            pickBtn.connect('clicked', () => {
                this.hide(false);
                try {
                    if (win.minimized && win.unminimize) {
                        win.unminimize();
                    }
                    const ws = win.get_workspace ? win.get_workspace() : null;
                    if (ws && ws.activate_with_focus) {
                        ws.activate_with_focus(win, global.get_current_time());
                    } else {
                        win.activate(global.get_current_time());
                    }
                } catch (e) {
                    global.logError(e);
                }
            });
            rowWrap.add_child(pickBtn);

            const closeBtn = new St.Button({
                label: '×',
                reactive: true,
                track_hover: true,
                y_align: St.Align.MIDDLE,
                style: `width: 22px; height: 22px; border-radius: 11px; color: ${cssOf(p.dim)}; font-size: 14px; background-color: transparent;`,
            });
            closeBtn.connect('notify::hover', () => {
                closeBtn.set_style(closeBtn.hover
                    ? `width: 22px; height: 22px; border-radius: 11px; color: ${cssOf(p.onAccent)}; font-size: 14px; background-color: ${cssOf(p.bad, 0.85)};`
                    : `width: 22px; height: 22px; border-radius: 11px; color: ${cssOf(p.dim)}; font-size: 14px; background-color: transparent;`);
            });
            closeBtn.connect('clicked', () => {
                try {
                    win.delete(global.get_current_time());
                } catch (e) {
                    global.logError(e);
                }
                this.hide(false);
            });
            rowWrap.add_child(closeBtn);

            rowWrap.connect('enter-event', () => {
                rowWrap.set_style(`spacing: 8px; padding: 8px 10px; border-radius: 12px; background-color: ${cssOf(isFocused ? p.raised : p.track)};`);
                return Clutter.EVENT_PROPAGATE;
            });
            rowWrap.connect('leave-event', () => {
                rowWrap.set_style(`spacing: 8px; padding: 8px 10px; border-radius: 12px; background-color: ${cssOf(isFocused ? p.raised : p.card)};`);
                return Clutter.EVENT_PROPAGATE;
            });

            root.add_child(rowWrap);
        });

        glass.content.add_child(root);
        Main.layoutManager.addChrome(glass.actor, {
            affectsStruts: false,
            affectsInputRegion: true,
            visibleInFullscreen: false,
        });

        const [, natW] = root.get_preferred_width(-1);
        const [, natH] = root.get_preferred_height(-1);
        const w = Math.max(Math.round(PICKER_W * sf), Math.ceil(natW));
        const h = Math.max(Math.round(72 * sf), Math.ceil(natH));
        const wa = workAreaForPrimary();
        const ax = anchorRect ? anchorRect.x + anchorRect.w / 2 : wa.x + wa.width / 2;
        const ay = anchorRect ? anchorRect.y : wa.y + wa.height;
        const x = Math.round(Math.max(wa.x + 8, Math.min(ax - w / 2, wa.x + wa.width - w - 8)));
        const y = Math.round(Math.max(wa.y + 8, Math.min(ay - h - Math.round(GAP_PX * sf), wa.y + wa.height - h - 8)));

        if (same || !anchorRect) {
            glass.setShape({ x, y, w, h, r: Math.round(18 * sf) }, null);
        } else {
            glass.setShape({ x: anchorRect.x, y: anchorRect.y, w: Math.max(40, anchorRect.w), h: Math.max(36, anchorRect.h), r: Math.round(18 * sf) }, null);
            glass.setShape({ x, y, w, h, r: Math.round(18 * sf) }, M.Motion.follow);
        }

        glass.actor.connect('enter-event', () => {
            this._inside = true;
            this._cancelLeave();
            return Clutter.EVENT_PROPAGATE;
        });
        glass.actor.connect('leave-event', (_a, ev) => {
            let rel = null;
            try {
                rel = ev.get_related();
            } catch (_e) {
                rel = null;
            }
            this._inside = Boolean(rel && glass.actor.contains(rel));
            if (!this._inside) {
                this.scheduleHide();
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._escId = global.stage.connect('key-press-event', (_s, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) {
                this.hide(false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    scheduleHide() {
        if (this._leaveId || !this._glass) {
            return;
        }
        this._leaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LEAVE_MS, () => {
            this._leaveId = 0;
            if (!this._inside) {
                this.hide(false);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelLeave() {
        if (this._leaveId) {
            GLib.Source.remove(this._leaveId);
            this._leaveId = 0;
        }
    }

    hide(_immediate = false) {
        this._cancelLeave();
        this._inside = false;
        if (this._escId) {
            try {
                global.stage.disconnect(this._escId);
            } catch (_e) {
                // Already disconnected.
            }
            this._escId = 0;
        }
        const g = this._glass;
        this._glass = null;
        this._appId = null;
        if (g) {
            try {
                if (g.actor) {
                    g.actor.hide();
                    Main.layoutManager.removeChrome(g.actor);
                }
            } catch (_e) {
                // Not tracked.
            }
            if (_immediate) {
                try {
                    g.destroy();
                } catch (_e) {
                    // Already destroyed.
                }
            } else {
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    try {
                        g.destroy();
                    } catch (_e) {
                        // Already destroyed.
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    destroy() {
        this._destroyed = true;
        this.hide(true);
    }
}

module.exports = { WindowPicker };
