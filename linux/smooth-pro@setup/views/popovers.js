'use strict';
// The CPU, RAM and network panels.

const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Cinnamon = imports.gi.Cinnamon;
const U = require('./views/util');
const { formatRate } = require('./logic');

const PAD = 18;
const W = 340;
const IN = W - 2 * PAD;
const POINTS = 60;

// comm (15 chars) -> Cinnamon.App, built lazily once
let _exeMap = null;
function appForComm(comm) {
    if (!_exeMap) {
        _exeMap = new Map();
        try {
            for (const app of Cinnamon.AppSystem.get_default().get_all()) {
                const info = app.get_app_info && app.get_app_info();
                if (!info) {
                    continue;
                }
                const exe = info.get_executable && info.get_executable();
                if (exe) {
                    const base = exe.slice(exe.lastIndexOf('/') + 1).slice(0, 15);
                    if (!_exeMap.has(base)) {
                        _exeMap.set(base, app);
                    }
                }
                const id = (app.get_id() || '').replace(/\.desktop$/, '');
                const short = id.slice(id.lastIndexOf('.') + 1).toLowerCase().slice(0, 15);
                if (short && !_exeMap.has(short)) {
                    _exeMap.set(short, app);
                }
            }
        } catch (e) {
            global.logError(e);
        }
    }
    const key = String(comm).toLowerCase();
    const hit = _exeMap.get(comm) || _exeMap.get(key);
    if (hit || key.length < 5) {
        return hit || null;
    }
    // chrome -> google-chrome.desktop
    for (const [name, app] of _exeMap) {
        if (name.toLowerCase().endsWith(`-${key}`)) {
            _exeMap.set(comm, app);
            return app;
        }
    }
    return null;
}

function resetAppCache() {
    _exeMap = null;
}

function title(K, text, right) {
    const h = K.box({ style: 'height: 22px; margin-bottom: 10px;' });
    h.add_child(K.label(text, { size: 14, weight: 600, expand: true }));
    const r = K.label(right || '', { size: 12.5, color: 'dim', xAlign: Clutter.ActorAlign.END });
    h.add_child(r);
    return { actor: h, right: r };
}

// Helper processes count towards the app they belong to.
function byApp(list, key) {
    const out = new Map();
    for (const p of list) {
        const app = appForComm(p.name);
        const id = app ? app.get_id() : p.name;
        const row = out.get(id) || { name: p.name, id, app, cpu: 0, rss: 0 };
        out.set(id, { ...row, cpu: row.cpu + p.cpu, rss: row.rss + p.rss });
    }
    return [...out.values()].sort((a, b) => b[key] - a[key]);
}

// Rows of top processes: {actor, set(list)}
function procRows(K, width, memory) {
    const box = K.box({ vertical: true });
    const rows = [];
    for (let i = 0; i < 6; i++) {
        const r = K.box({ spacing: 12, style: `width: ${width}px; height: 38px;` });
        const ic = K.bin(null, { style: 'width: 26px;', yAlign: Clutter.ActorAlign.CENTER });
        const name = K.label('', { size: 13, expand: true });
        const val = K.label('', { size: 13, weight: 600, xAlign: Clutter.ActorAlign.END, width: 74 });
        r.add_child(ic);
        r.add_child(name);
        r.add_child(val);
        r.opacity = 0;
        rows.push({ r, ic, name, val, key: null });
        box.add_child(r);
    }
    const set = raw => {
        const list = byApp(raw, memory ? 'rss' : 'cpu');
        rows.forEach((row, i) => {
            const p = list[i];
            if (!p) {
                row.r.opacity = 0;
                return;
            }
            row.r.opacity = 255;
            if (row.key !== p.id) {
                row.key = p.id;
                const app = p.app;
                const ic = app ? K.appIcon(app, 24) : K.disc(K.icon('application-x-executable-symbolic', 13, 'dim'), 24, { radius: 7 });
                row.ic.set_child(ic);
                row.name.set_text(app ? app.get_name() : p.name.charAt(0).toUpperCase() + p.name.slice(1));
            }
            row.val.set_text(memory ? U.fmtBytes(p.rss) : U.fmtShare(p.cpu));
        });
    };
    return { actor: box, set };
}

class CpuView {
    constructor(ctx, memory = false) {
        this.ctx = ctx;
        const K = (this.K = ctx.kit);
        this._memory = memory;
        this.actor = K.box({ vertical: true, name: memory ? 'smooth-pro-ram-popover' : 'smooth-pro-cpu-popover', style: `width: ${IN}px; padding: ${PAD}px ${PAD}px 12px ${PAD}px;` });
        this._title = title(K, memory ? 'RAM' : 'CPU', '');
        this.actor.add_child(this._title.actor);
        const card = K.box({ spacing: 16, style: `background-color: ${K.c('card')}; border-radius: 14px; height: 80px; padding: 0 14px; width: ${IN - 28}px; margin-bottom: 14px;` });
        if (memory) {
            this._ring = K.ring(54, 5);
            this._ring.actor.y_align = Clutter.ActorAlign.CENTER;
            card.add_child(this._ring.actor);
            const v = K.box({ vertical: true, yAlign: Clutter.ActorAlign.CENTER });
            this._big = K.label('0%', { size: 24, weight: 600 });
            v.add_child(this._big);
            v.add_child(K.label('đang dùng', { size: 13, color: 'dim' }));
            card.add_child(v);
        } else {
            this._big = K.label('0%', { size: 24, weight: 600, width: 70, name: 'smooth-pro-cpu-big' });
            card.add_child(this._big);
            this._chart = K.chart(IN - 28 - 70 - 16, 50, { fill: false, stroke: 1.6 });
            this._chart.actor.y_align = Clutter.ActorAlign.CENTER;
            card.add_child(this._chart.actor);
        }
        this.actor.add_child(card);
        this.actor.add_child(K.label(memory ? 'Dùng nhiều RAM nhất' : 'Dùng nhiều CPU nhất', { size: 13, color: 'dim', style: 'height: 20px; margin-bottom: 8px;' }));
        this._rows = procRows(K, IN, memory);
        this.actor.add_child(this._rows.actor);
        const sampler = ctx.host.procs();
        this._sub = sampler.subscribe(top => this._rows.set(memory ? top.rss : top.cpu));
        this._sampler = sampler;
        this._rows.set(memory ? sampler.top.rss : sampler.top.cpu);
        this.refresh(ctx.vm());
    }

    refresh(vm) {
        const s = vm.sys || {};
        if (this._memory) {
            const v = Math.max(0, Math.min(1, (s.ram || 0) / 100));
            this._big.set_text(`${Math.round(v * 100)}%`);
            this._ring.set(v, this.K.load(v));
            this._title.right.set_text(s.ramTotalGb ? `${U.comma(Number(s.ramUsedGb))} GB / ${U.comma(Number(s.ramTotalGb))} GB` : '');
        } else {
            const v = Math.max(0, Math.min(1, (s.cpu || 0) / 100));
            this._big.set_text(`${Math.round(v * 100)}%`);
            this._chart.set(U.padHistory((s.cpuHistory || []).map(x => x / 100), POINTS, 0), this.K.load(v));
        }
    }

    destroy() {
        this._sampler.unsubscribe(this._sub);
        this.actor.destroy();
    }
}

class NetView {
    constructor(ctx) {
        this.ctx = ctx;
        const K = ctx.kit;
        this.actor = K.box({ vertical: true, name: 'smooth-pro-net-popover', style: `width: ${IN}px; padding: ${PAD}px;` });
        this._title = title(K, 'Mạng', '');
        this.actor.add_child(this._title.actor);
        const card = K.box({ vertical: true, style: `background-color: ${K.c('card')}; border-radius: 14px; width: ${IN - 28}px; height: 116px; padding: 8px 14px 14px 14px; margin-bottom: 10px;` });
        this._peak = K.label('', { size: 11, color: 'faint', style: 'height: 16px;' });
        this._peak.x_align = Clutter.ActorAlign.END;
        card.add_child(this._peak);
        const stack = new St.Widget({ layout_manager: new Clutter.BinLayout() });
        this._charts = ['good', 'accent'].map(c => K.chart(IN - 28, 100, { color: K.pal[c], stroke: 1.7 }));
        this._charts.forEach(c => stack.add_child(c.actor));
        card.add_child(stack);
        this.actor.add_child(card);
        const pair = K.box({ spacing: 10 });
        const mk = (label, colour) => {
            const c = K.box({ vertical: true, spacing: 3, style: `background-color: ${K.c('card')}; border-radius: 14px; width: ${(IN - 10) / 2 - 28}px; padding: 11px 14px;` });
            const top = K.box({ spacing: 7 });
            top.add_child(new St.Widget({ y_align: Clutter.ActorAlign.CENTER, style: `width: 7px; height: 7px; border-radius: 3.5px; background-color: ${K.c(colour)};` }));
            top.add_child(K.label(label, { size: 12, color: 'dim' }));
            c.add_child(top);
            const v = K.label('0 KB/s', { size: 15, weight: 600 });
            c.add_child(v);
            pair.add_child(c);
            return v;
        };
        this._down = mk('Tải xuống', 'accent');
        this._up = mk('Tải lên', 'good');
        this.actor.add_child(pair);
        this.refresh(ctx.vm());
    }

    refresh(vm) {
        const s = vm.sys || {};
        const hist = U.padHistory(s.netHistory, POINTS, [0, 0]).map(U.netPair);
        const peak = hist.reduce((m, e) => Math.max(m, e[0], e[1]), 64 * 1024);
        this._peak.set_text(formatRate(peak));
        this._charts[0].set(hist.map(e => e[1] / peak));
        this._charts[1].set(hist.map(e => e[0] / peak));
        this._down.set_text(formatRate(Number(s.netRx) || 0));
        this._up.set_text(formatRate(Number(s.netTx) || 0));
        this._title.right.set_text(s.netOnline === false ? 'Không có mạng' : s.netKind || '');
    }

    destroy() {
        this.actor.destroy();
    }
}

module.exports = {
    cpu: ctx => new CpuView(ctx, false),
    ram: ctx => new CpuView(ctx, true),
    net: ctx => new NetView(ctx),
    media: ctx => require('./views/media').build(ctx),
    resetAppCache,
};
