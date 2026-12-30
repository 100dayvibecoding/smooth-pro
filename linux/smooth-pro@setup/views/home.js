'use strict';
// Home: greeting and time, music, timer, to-do and notifications, week and agenda.

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const { spawn } = require('./views/kit');
const U = require('./views/util');
const Clock = require('./clock');
const { buildMedia } = require('./views/media');
const { greetingVi, formatFullDateVi } = require('./logic');

const W = 456;
const PAD = 18;
const IN = W - 2 * PAD; // 420
const LIST_H = 206;
const ENTRY_H = 36;
const GAP = 12;

function firstName() {
    const real = GLib.get_real_name();
    if (real && real !== 'Unknown') {
        return real.split(' ')[0];
    }
    return GLib.get_user_name();
}

function capital(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

class HomeView {
    constructor(ctx) {
        this.ctx = ctx;
        const K = (this.K = ctx.kit);
        this._tab = ctx.host.homeTab;
        this._weekOffset = 0;
        this._day = U.isoDay(new Date());
        this._listSig = '';
        this._mediaShown = false;
        this._timerSig = '';

        this.actor = K.box({ vertical: true, spacing: 0, name: 'smooth-pro-home-panel', style: `width: ${IN}px; padding: ${PAD}px;` });

        // header
        const head = K.box({ style: 'height: 44px; margin-bottom: 14px;' });
        const left = K.box({ vertical: true, expand: true, yAlign: Clutter.ActorAlign.CENTER });
        this._greet = K.label('', { size: 17, weight: 600 });
        this._date = K.label('', { size: 13, color: 'dim', style: 'margin-top: 1px;' });
        left.add_child(this._greet);
        left.add_child(this._date);
        head.add_child(left);
        this._time = K.label('', { size: 27, weight: 600, style: 'margin-right: 4px;', name: 'smooth-pro-home-clock' });
        head.add_child(this._time);
        head.add_child(K.iconButton('gear', {
            size: 32, iconSize: 16, accessible: 'Cài đặt',
            onClick: () => {
                ctx.host.close();
                spawn('cinnamon-settings');
            },
        }));
        this.actor.add_child(head);

        this._mediaSlot = K.box({ vertical: true });
        this._mediaSlot.hide();
        this.actor.add_child(this._mediaSlot);
        this._timerSlot = K.box({ vertical: true, style: `margin-bottom: ${GAP}px;` });
        this.actor.add_child(this._timerSlot);

        this._tabsSlot = K.box({ vertical: true, style: 'margin-bottom: 6px;' });
        this.actor.add_child(this._tabsSlot);
        this._listSlot = K.box({ vertical: true, style: `height: ${LIST_H}px; margin-bottom: 8px;` });
        this.actor.add_child(this._listSlot);

        this._calSlot = K.box({ vertical: true });
        this.actor.add_child(this._calSlot);

        this.refresh(ctx.vm());
        this._buildTabs();
        this._buildList(true);
        this._buildCalendar();
    }

    get focusActor() {
        return null;
    }

    // ---- media
    _syncMedia(vm) {
        const player = vm.player;
        const want = !!(player && (player.title || player.status === 'Playing' || player.status === 'Paused'));
        if (want !== this._mediaShown) {
            this._mediaShown = want;
            this._mediaSlot.visible = want;
            this._mediaSlot.set_style(`margin-bottom: ${GAP}px;`);
            this._mediaSlot.destroy_all_children();
            this._media = null;
            if (want) {
                this._media = buildMedia(this.ctx, IN);

                this._mediaSlot.add_child(this._media.actor);
            }
            this.ctx.host.relayout(this);
        }
        if (this._media) {
            this._media.update(player, vm.mediaPos || 0);
        }
    }

    // ---- timer
    _syncTimer(vm) {
        const t = vm.timer || {};
        const sig = t.running ? `run|${t.focus ? 1 : 0}` : 'idle';
        if (sig !== this._timerSig) {
            this._timerSig = sig;
            this._buildTimer(t);
        }
        if (t.running && this._tLabel) {
            this._tLabel.set_text(U.countdown(t.remainingSec));
            this._tRing.set((t.remainingSec || 0) / Math.max(1, t.totalSec || 1));
        }
    }

    _buildTimer(t) {
        const K = this.K;
        const ctx = this.ctx;
        this._timerSlot.destroy_all_children();
        this._tLabel = null;
        const card = K.box({ spacing: 6, style: `background-color: ${K.c('card')}; border-radius: 14px; width: ${IN - 21}px; height: 50px; padding: 0 9px 0 12px;`, name: 'smooth-pro-timer-card' });
        if (t.running) {
            this._tRing = K.ring(26, 3.2);
            this._tRing.actor.y_align = Clutter.ActorAlign.CENTER;
            card.add_child(this._tRing.actor);
            this._tLabel = K.label(U.countdown(t.remainingSec), { size: 20, weight: 600, width: 96, style: 'margin-left: 6px;' });
            card.add_child(this._tLabel);
            card.add_child(K.label(t.focus ? 'Tập trung: đã tắt thông báo' : 'Hẹn giờ', { size: 12.5, color: 'dim', expand: true }));
            card.add_child(K.iconButton('window-close-symbolic', { size: 34, name: 'smooth-pro-timer-cancel', accessible: 'Kết thúc', onClick: () => ctx.actions.cancelTimer && ctx.actions.cancelTimer() }));
        } else {
            card.add_child(K.glyph('stopwatch', 18, 'dim'));
            const f = K.field({
                hint: 'Hẹn giờ 10 phút',
                height: 34,
                style: 'background-color: transparent; padding: 0 2px;',
                name: 'smooth-pro-timer-entry',
                onActivate: (text, entry) => {
                    const m = U.parseTimerInput(text);
                    if (m) {
                        entry.set_text('');
                        ctx.actions.startTimer(m);
                    }
                },
            });
            f.actor.x_expand = true;
            f.actor.y_align = Clutter.ActorAlign.CENTER;
            card.add_child(f.actor);
            const chips = K.box({ spacing: 6, yAlign: Clutter.ActorAlign.CENTER });
            const chip = (text, name, extra, onClick) => chips.add_child(K.textButton(text, { name, radius: 11, onClick, ...extra }));
            chip('5 min', 'smooth-pro-timer-5', {}, () => ctx.actions.startTimer(5));
            chip('15 min', 'smooth-pro-timer-15', {}, () => ctx.actions.startTimer(15));
            chip('Tập trung 25', 'smooth-pro-timer-25', { kind: 'primary', glyph: 'target' }, () => ctx.actions.startTimer(25, { focus: true }));
            card.add_child(chips);
        }
        this._timerSlot.add_child(card);
    }

    // ---- tabs + list
    _data() {
        const d = (this.ctx.store && this.ctx.store.data) || {};
        const vm = this.ctx.vm();
        return {
            todos: Array.isArray(d.todos) ? d.todos : [],
            notes: vm.notifications || [],
        };
    }

    _tabLabels() {
        const d = this._data();
        const open = d.todos.filter(t => !t.done).length;
        return [
            open ? `Việc cần làm  ${open}` : 'Việc cần làm',
            d.notes.length ? `Thông báo  ${d.notes.length}` : 'Thông báo',
        ];
    }

    _buildTabs() {
        const K = this.K;
        this._tabsSlot.destroy_all_children();
        const labels = this._tabLabels();
        const ids = ['todo', 'notes'];
        this._segs = K.segments(ids.map((id, i) => ({
            label: labels[i],
            on: this._tab === id,
            name: `smooth-pro-tab-${id}`,
            onClick: () => {
                if (this._tab !== id) {
                    this._tab = id;
                    this.ctx.host.homeTab = id;
                    this._buildTabs();
                    this._buildList(true);
                }
            },
        })), { width: IN - 6, height: 30 });
        this._tabsSlot.add_child(this._segs.actor);
    }

    _sig() {
        const d = this._data();
        if (this._tab === 'todo') {
            return 't' + d.todos.map(t => `${t.id}:${t.done ? 1 : 0}:${t.text}`).join(',');
        }
        return 'n' + Math.floor(Date.now() / 60000) + d.notes.map(n => n.id).join(',');
    }

    _buildList(force) {
        const sig = this._sig();
        if (!force && sig === this._listSig) {
            return;
        }
        this._listSig = sig;
        const K = this.K;
        const ctx = this.ctx;
        const d = this._data();
        this._listSlot.destroy_all_children();
        if (this._tab === 'todo') {
            const listH = LIST_H - ENTRY_H - 6;
            if (!d.todos.length) {
                this._listSlot.add_child(K.empty('checklist', 'Đã hoàn thành', 'Ghi lại việc cần nhớ', listH));
            } else {
                const col = K.box({ vertical: true });
                for (const t of d.todos) {
                    col.add_child(this._todoRow(t));
                }
                this._listSlot.add_child(K.scroll(col, { height: listH }));
            }
            const f = K.field({
                hint: 'Thêm việc',
                icon: 'list-add-symbolic',
                height: ENTRY_H,
                radius: 11,
                width: IN - 28,
                name: 'smooth-pro-todo-entry',
                style: 'margin-top: 6px;',
                onActivate: (text, entry) => {
                    if (ctx.store && ctx.store.addTodo(text)) {
                        entry.set_text('');
                        this._buildTabs();
                        this._buildList(true);
                        if (this._todoEntry) {
                            global.stage.set_key_focus(this._todoEntry.clutter_text);
                        }
                    }
                },
            });
            this._todoEntry = f.entry;
            this._listSlot.add_child(f.actor);
            return;
        }
        ctx.actions.clearUnread();
        if (!d.notes.length) {
            this._listSlot.add_child(K.empty('bell', 'Không có thông báo', 'Mọi thứ đang yên tĩnh', LIST_H));
            return;
        }
        const col = K.box({ vertical: true });
        for (const n of d.notes) {
            col.add_child(this._noteRow(n));
        }
        this._listSlot.add_child(K.scroll(col, { height: LIST_H }));
    }

    _todoRow(t) {
        const K = this.K;
        const ctx = this.ctx;
        const row = K.box({ spacing: 10, style: 'height: 36px; padding: 0 2px 0 8px;' });
        const box = t.done
            ? K.disc(K.icon('object-select-symbolic', 11, 'onAccent'), 18, { bg: 'accent', radius: 6 })
            : K.bin(null, { style: `width: 15px; height: 15px; border-radius: 6px; border: 1.6px solid ${K.c('faint')};`, yAlign: Clutter.ActorAlign.CENTER });
        row.add_child(box);
        row.add_child(K.label(t.text, { size: 13, color: t.done ? 'faint' : 'text', expand: true }));
        row.add_child(K.iconButton('window-close-symbolic', {
            size: 26, iconSize: 12, accessible: 'Xóa', name: 'smooth-pro-todo-remove',
            onClick: () => {
                ctx.store && ctx.store.removeTodo(t.id);
                this._buildTabs();
                this._buildList(true);
            },
        }));
        return K.button({
            child: row, fill: true, style: `width: ${IN}px;`, radius: 10, press: 0.98, accessible: t.text,
            onClick: () => {
                ctx.store && ctx.store.toggleTodo(t.id);
                this._buildTabs();
                this._buildList(true);
            },
        });
    }

    _noteRow(n) {
        const K = this.K;
        const row = K.box({ spacing: 10, style: `width: ${IN - 10}px; height: 54px; padding: 0 2px 0 8px;` });
        const ic = n.gicon || n.iconName ? K.icon(n.iconName, 18, 'text', { gicon: n.gicon })
            : K.label((n.app || n.title || '?').charAt(0).toUpperCase(), { size: 13, weight: 600 });
        row.add_child(K.disc(ic, 32));
        const v = K.box({ vertical: true, expand: true, yAlign: Clutter.ActorAlign.CENTER, spacing: 2 });
        const top = K.box({ spacing: 8 });
        top.add_child(K.label(n.title || n.app || '', { size: 13, weight: 600, expand: true }));
        top.add_child(K.label(U.agoVi((Date.now() - (n.ts || Date.now())) / 1000), { size: 11.5, color: 'faint' }));
        v.add_child(top);
        v.add_child(K.label(String(n.body || n.app || '').replace(/\n/g, ' '), { size: 12, color: 'dim' }));
        row.add_child(v);
        row.add_child(K.iconButton('window-close-symbolic', { size: 28, iconSize: 13, accessible: 'Xóa', onClick: () => this.ctx.actions.dismissNotification(n.id) }));
        return row;
    }

    // ---- calendar + agenda
    _agenda() {
        const d = (this.ctx.store && this.ctx.store.data) || {};
        return Array.isArray(d.agenda) ? d.agenda : [];
    }

    _buildCalendar() {
        const K = this.K;
        const ctx = this.ctx;
        this._calSlot.destroy_all_children();
        const today = new Date();
        const days = U.weekDays(today, this._weekOffset, today);
        const mid = days[3].date;

        const head = K.box({ style: `width: ${IN}px; height: 32px;` });
        const t = K.box({ spacing: 6, expand: true });
        t.add_child(K.label(U.monthTitleVi(mid), { size: 14, weight: 600 }));
        t.add_child(K.spacer(6));
        t.add_child(K.glyph('down', 13, 'dim'));
        head.add_child(t);
        if (this._weekOffset !== 0) {
            head.add_child(K.textButton('Hôm nay', { height: 28, onClick: () => { this._weekOffset = 0; this._day = U.isoDay(today); this._buildCalendar(); } }));
        }
        head.add_child(K.iconButton('go-previous-symbolic', { size: 28, iconSize: 13, accessible: 'Tuần trước', onClick: () => { this._weekOffset--; this._buildCalendar(); } }));
        head.add_child(K.iconButton('go-next-symbolic', { size: 28, iconSize: 13, accessible: 'Tuần sau', onClick: () => { this._weekOffset++; this._buildCalendar(); } }));
        this._calSlot.add_child(head);

        const names = K.box({ style: 'height: 22px;' });
        const nums = K.box({ style: 'height: 40px;' });
        const agenda = this._agenda();
        for (const d of days) {
            names.add_child(K.label(d.label, { size: 11.5, color: 'faint', expand: true, xAlign: Clutter.ActorAlign.CENTER }));
            const on = d.iso === this._day;
            const count = Math.min(3, agenda.filter(a => a.day === d.iso).length);
            const cell = K.box({ vertical: true, xAlign: Clutter.ActorAlign.CENTER, yAlign: Clutter.ActorAlign.CENTER });
            cell.add_child(K.label(String(d.day), { size: 13.5, weight: 600, color: on ? 'onAccent' : 'text', xAlign: Clutter.ActorAlign.CENTER, style: count ? 'margin-top: 3px;' : '' }));
            if (count) {
                const dots = K.box({ spacing: 2, xAlign: Clutter.ActorAlign.CENTER });
                for (let i = 0; i < count; i++) {
                    dots.add_child(new St.Widget({ style: `width: 3.4px; height: 3.4px; border-radius: 2px; background-color: ${K.c(on ? 'onAccent' : 'accent')};` }));
                }
                cell.add_child(dots);
            }
            const ring = !on && d.isToday ? `border: 1.5px solid ${K.c('accent')};` : '';
            const b = K.button({
                child: cell,
                style: `width: 36px; height: 36px; background-color: ${on ? K.c('accent') : 'transparent'};` + ring,
                hover: on ? '' : `background-color: ${K.c('glow')};`,
                radius: 10,
                press: 0.9,
                name: d.isToday ? 'smooth-pro-today' : undefined,
                onClick: () => { this._day = d.iso; this._buildCalendar(); },
            });
            nums.add_child(K.bin(b, { expand: true }));
        }
        this._calSlot.add_child(names);
        this._calSlot.add_child(nums);

        const list = K.box({ vertical: true, style: 'margin-top: 8px; margin-bottom: 8px;', spacing: 4 });
        const items = agenda.filter(a => a.day === this._day).sort((a, b) => String(a.time).localeCompare(String(b.time)));
        if (!items.length) {
            list.add_child(K.label('Chưa có lịch', { size: 13, color: 'dim', style: 'height: 36px; padding-left: 4px;' }));
        }
        for (const it of items.slice(0, 4)) {
            const r = K.box({ style: `width: ${IN - 7}px; height: 36px; border-radius: 11px; background-color: ${K.c('card')}; padding-left: 7px;`, spacing: 0 });
            r.add_child(K.bin(null, { style: `width: 3px; height: 20px; border-radius: 1.5px; background-color: ${K.c('accent')}; margin-right: 8px;`, yAlign: Clutter.ActorAlign.CENTER }));
            r.add_child(K.label(it.time || 'Cả ngày', { size: 12.5, weight: 600, color: 'dim', width: 62 }));
            r.add_child(K.label(it.title, { size: 13, expand: true }));
            r.add_child(K.iconButton('window-close-symbolic', {
                size: 26, iconSize: 12, accessible: 'Xóa',
                onClick: () => {
                    const st = ctx.store;
                    if (st) {
                        st.data.agenda = this._agenda().filter(a => a !== it);
                        st.scheduleSave();
                    }
                    this._buildCalendar();
                    ctx.host.relayout(this);
                },
            }));
            list.add_child(r);
        }
        this._calSlot.add_child(list);
        const isToday = this._day === U.isoDay(today);
        const f = K.field({
            hint: isToday ? 'Hôm nay, ăn trưa 13:00' : 'Ngày này, ăn trưa 13:00',
            icon: 'list-add-symbolic',
            height: ENTRY_H,
            radius: 11,
            width: IN - 28,
            name: 'smooth-pro-agenda-entry',
            onActivate: (text, entry) => {
                const p = U.parseAgendaInput(text);
                const st = ctx.store;
                if (!p || !st) {
                    return;
                }
                st.data.agenda = this._agenda().concat([{ id: Date.now(), day: this._day, time: p.time, title: p.title }]).slice(-60);
                st.scheduleSave();
                entry.set_text('');
                this._buildCalendar();
                ctx.host.relayout(this);
            },
        });
        this._calSlot.add_child(f.actor);
    }

    refresh(vm) {
        const now = new Date();
        const hm = Clock.timeText();
        if (this._time.text !== hm) {
            this._time.set_text(hm);
            this._greet.set_text(greetingVi(now.getHours(), firstName()));
            this._date.set_text(capital(formatFullDateVi(now)));
        }
        this._syncMedia(vm);
        this._syncTimer(vm);
        if (this._segs) {
            this._segs.setLabels(this._tabLabels());
            this._buildList(false);
        }
    }

    destroy() {
        this.actor.destroy();
    }
}

function build(ctx) {
    return new HomeView(ctx);
}

module.exports = { build, W };
