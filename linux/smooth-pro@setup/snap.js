'use strict';

const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Main = imports.ui.main;
const { SNAP_LAYOUTS, computeSnapRect, isInMaximizeHitbox, getMaximizeHitbox } = require('./logic');

const POLL_INTERVAL_MS = 120;
const HOVER_DWELL_MS = 320;
const LEAVE_GRACE_MS = 260;
const LAYOUT_W = 86;
const LAYOUT_H = 52;
const ZONE_PAD = 3;

class SnapLayouts {
    constructor({ isEnabled, isSuppressed, getTheme }) {
        this._isEnabled = isEnabled;
        this._isSuppressed = isSuppressed;
        this._getTheme = getTheme;
        this._destroyed = false;
        this._pollId = 0;
        this._dwellId = 0;
        this._leaveId = 0;
        this._hoverWin = null;
        this._activeWin = null;
        this._popup = null;
        this._preview = null;
        this._escId = 0;
    }

    start() {
        if (this._pollId) {
            return;
        }
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            if (this._destroyed) {
                this._pollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _getButtonLayout() {
        try {
            return global.settings.get_string('button-layout')
                || ':minimize,maximize,close';
        } catch (_e) {
            // Fallback to org.cinnamon.desktop.wm.preferences
        }
        try {
            const Gio = imports.gi.Gio;
            const s = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.wm.preferences' });
            return s.get_string('button-layout') || ':minimize,maximize,close';
        } catch (_e) {
            return ':minimize,maximize,close';
        }
    }

    _findTopWindowAt(px, py) {
        const ws = global.workspace_manager.get_active_workspace();
        if (!ws) {
            return null;
        }
        const actors = global.get_window_actors();
        for (let i = actors.length - 1; i >= 0; i--) {
            const actor = actors[i];
            const win = actor && actor.meta_window;
            if (!win || !actor.visible) {
                continue;
            }
            if (win.get_workspace && win.get_workspace() !== ws && !win.is_on_all_workspaces()) {
                continue;
            }
            if (win.minimized || win.is_fullscreen && win.is_fullscreen()) {
                continue;
            }
            const type = win.get_window_type();
            if (type !== Meta.WindowType.NORMAL) {
                continue;
            }
            if (win.allows_resize && !win.allows_resize()) {
                continue;
            }
            const r = win.get_frame_rect();
            if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height) {
                return win;
            }
        }
        return null;
    }

    _pointerInPopup(px, py) {
        if (!this._popup || !this._popup.visible) {
            return false;
        }
        const [ax, ay] = this._popup.get_transformed_position();
        const [aw, ah] = this._popup.get_transformed_size();
        const pad = 10;
        return px >= ax - pad && px <= ax + aw + pad && py >= ay - pad && py <= ay + ah + pad;
    }

    _tick() {
        if (!this._isEnabled() || this._isSuppressed()) {
            this._cancelDwell();
            if (this._popup) {
                this.hide();
            }
            return;
        }
        const [px, py, mods] = global.get_pointer();
        const dragging = Boolean(mods & Clutter.ModifierType.BUTTON1_MASK);
        const inPopupNow = this._pointerInPopup(px, py);
        if (dragging && !inPopupNow) {
            this._cancelDwell();
            if (this._popup) {
                this.hide();
            }
            return;
        }
        const layout = this._getButtonLayout();

        if (this._popup && this._activeWin) {
            const activeValid = !this._activeWin.minimized;
            const inBtn = activeValid && isInMaximizeHitbox(this._activeWin.get_frame_rect(), { x: px, y: py }, layout);
            if (inPopupNow || inBtn) {
                this._cancelLeave();
            } else {
                this._scheduleLeave();
            }
            return;
        }

        const win = this._findTopWindowAt(px, py);
        if (win && isInMaximizeHitbox(win.get_frame_rect(), { x: px, y: py }, layout)) {
            if (this._hoverWin !== win) {
                this._hoverWin = win;
                this._scheduleDwell(win, layout);
            }
        } else {
            this._hoverWin = null;
            this._cancelDwell();
        }
    }

    _scheduleDwell(win, layout) {
        this._cancelDwell();
        this._dwellId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_DWELL_MS, () => {
            this._dwellId = 0;
            if (this._destroyed || !this._isEnabled() || this._isSuppressed()) {
                return GLib.SOURCE_REMOVE;
            }
            const [px, py] = global.get_pointer();
            if (this._hoverWin === win && !win.minimized
                && isInMaximizeHitbox(win.get_frame_rect(), { x: px, y: py }, layout)) {
                this.showForWindow(win, layout);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelDwell() {
        if (this._dwellId) {
            GLib.Source.remove(this._dwellId);
            this._dwellId = 0;
        }
    }

    _scheduleLeave() {
        if (this._leaveId) {
            return;
        }
        this._leaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LEAVE_GRACE_MS, () => {
            this._leaveId = 0;
            this.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelLeave() {
        if (this._leaveId) {
            GLib.Source.remove(this._leaveId);
            this._leaveId = 0;
        }
    }

    _getWorkArea(win) {
        const monIdx = win.get_monitor ? win.get_monitor() : Main.layoutManager.primaryIndex;
        const safeIdx = monIdx >= 0 ? monIdx : Main.layoutManager.primaryIndex;
        const ws = global.workspace_manager.get_active_workspace();
        if (ws && ws.get_work_area_for_monitor) {
            return ws.get_work_area_for_monitor(safeIdx);
        }
        return Main.layoutManager.monitors[safeIdx] || Main.layoutManager.primaryMonitor;
    }

    _showPreview(win, zone) {
        const wa = this._getWorkArea(win);
        const r = computeSnapRect(wa, zone, 8);
        if (!this._preview) {
            this._preview = new St.Widget({
                name: 'smooth-pro-snap-preview',
                style_class: `sp-snap-preview sp-${this._getTheme()}`,
                reactive: false,
            });
            Main.uiGroup.add_child(this._preview);
        }
        this._preview.set_style_class_name(`sp-snap-preview sp-${this._getTheme()}`);
        this._preview.set_position(r.x, r.y);
        this._preview.set_size(r.w, r.h);
        this._preview.show();
        if (this._popup) {
            Main.uiGroup.set_child_above_sibling(this._popup, this._preview);
        }
    }

    _hidePreview() {
        if (this._preview) {
            this._preview.hide();
        }
    }

    _applySnap(win, zone) {
        if (!win) {
            return;
        }
        const wa = this._getWorkArea(win);
        const r = computeSnapRect(wa, zone, 8);
        this.hide();
        try {
            if (win.get_maximized && win.get_maximized() !== 0) {
                win.unmaximize(Meta.MaximizeFlags.BOTH);
            }
            if (win.unminimize && win.minimized) {
                win.unminimize();
            }
            win.move_resize_frame(true, r.x, r.y, r.w, r.h);
            win.activate(global.get_current_time());
        } catch (e) {
            global.logError(e);
        }
    }

    _buildLayoutCard(win, layoutDef) {
        const card = new St.Widget({
            style_class: 'sp-snap-layout',
            width: LAYOUT_W,
            height: LAYOUT_H,
            layout_manager: new Clutter.FixedLayout(),
            reactive: false,
        });
        for (const zone of layoutDef.zones) {
            const x = Math.round(zone.x * LAYOUT_W) + ZONE_PAD;
            const y = Math.round(zone.y * LAYOUT_H) + ZONE_PAD;
            const w = Math.round((zone.x + zone.w) * LAYOUT_W) - ZONE_PAD - x;
            const h = Math.round((zone.y + zone.h) * LAYOUT_H) - ZONE_PAD - y;
            const btn = new St.Button({
                name: `smooth-pro-snap-${layoutDef.id}-${zone.id}`,
                style_class: 'sp-snap-zone',
                width: Math.max(12, w),
                height: Math.max(12, h),
                reactive: true,
                track_hover: true,
                can_focus: true,
            });
            btn.set_position(x, y);
            btn.connect('notify::hover', () => {
                if (btn.hover) {
                    this._showPreview(win, zone);
                } else {
                    this._hidePreview();
                }
            });
            btn.connect('clicked', () => this._applySnap(win, zone));
            card.add_child(btn);
        }
        return card;
    }

    showForWindow(win, buttonLayout) {
        this.hide();
        if (!win || this._destroyed) {
            return;
        }
        this._activeWin = win;
        const theme = this._getTheme();
        const popup = new St.BoxLayout({
            name: 'smooth-pro-snap-popup',
            style_class: `sp-snap-popup sp-${theme}`,
            vertical: true,
            reactive: true,
        });
        const title = new St.Label({
            text: 'Bố cục chia cửa sổ',
            style_class: 'sp-snap-title',
        });
        popup.add_child(title);

        const row1 = new St.BoxLayout({ style_class: 'sp-snap-row' });
        const row2 = new St.BoxLayout({ style_class: 'sp-snap-row' });
        SNAP_LAYOUTS.forEach((def, idx) => {
            const card = this._buildLayoutCard(win, def);
            if (idx < 3) {
                row1.add_child(card);
            } else {
                row2.add_child(card);
            }
        });
        popup.add_child(row1);
        popup.add_child(row2);

        this._popup = popup;
        Main.layoutManager.addChrome(popup, {
            affectsStruts: false,
            affectsInputRegion: true,
            visibleInFullscreen: false,
        });
        const [, natW] = popup.get_preferred_width(-1);
        const [, natH] = popup.get_preferred_height(-1);
        const frame = win.get_frame_rect();
        const hitbox = getMaximizeHitbox(frame, buttonLayout || this._getButtonLayout());
        const wa = this._getWorkArea(win);
        const anchorX = hitbox ? (hitbox.x1 + hitbox.x2) / 2 : frame.x + frame.width - 70;
        const anchorY = hitbox ? hitbox.y2 : frame.y + 38;
        const px = Math.round(Math.max(wa.x + 8, Math.min(anchorX - natW + 46, wa.x + wa.width - natW - 8)));
        const py = Math.round(Math.max(wa.y + 4, Math.min(anchorY + 2, wa.y + wa.height - natH - 8)));
        popup.set_position(px, py);
        popup.opacity = 0;
        popup.ease({
            opacity: 255,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._escId = global.stage.connect('key-press-event', (_s, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) {
                this.hide();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    hide() {
        this._cancelLeave();
        this._hidePreview();
        if (this._escId) {
            try {
                global.stage.disconnect(this._escId);
            } catch (_e) {
                // Already disconnected.
            }
            this._escId = 0;
        }
        if (this._popup) {
            try {
                Main.layoutManager.removeChrome(this._popup);
            } catch (_e) {
                // Not tracked as chrome.
            }
            try {
                this._popup.remove_all_transitions();
                this._popup.destroy();
            } catch (_e) {
                // Already destroyed.
            }
            this._popup = null;
        }
        this._activeWin = null;
    }

    destroy() {
        this._destroyed = true;
        this._cancelDwell();
        this._cancelLeave();
        if (this._pollId) {
            GLib.Source.remove(this._pollId);
            this._pollId = 0;
        }
        this.hide();
        if (this._preview) {
            try {
                this._preview.destroy();
            } catch (_e) {
                // Already destroyed.
            }
            this._preview = null;
        }
    }
}

module.exports = { SnapLayouts };
