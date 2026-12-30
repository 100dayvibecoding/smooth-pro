'use strict';
// AI limits: one card per service with what is left of each window.

const Clutter = imports.gi.Clutter;
const Glyphs = require('./glyphs');
const { helpers } = require('./barparts');
const { spawn } = require('./views/kit');

const W = 400;
const PAD = 18;
const CARD_PAD = 14;
const BAR_W = W - 2 * PAD - 2 * CARD_PAD;

function ago(sec) {
    return sec < 60 ? 'Vừa cập nhật' : `Cập nhật ${helpers.span(sec).replace(/ 0[hm]$/, '')} trước`;
}

class AiView {
    constructor(ctx) {
        this.ctx = ctx;
        const K = (this.K = ctx.kit);
        this.actor = K.box({ vertical: true, name: 'smooth-pro-ai-panel', style: `width: ${W - 2 * PAD}px; padding: ${PAD}px;` });
        const head = K.box({ style: 'height: 30px; margin-bottom: 12px; spacing: 8px;' });
        head.add_child(K.label('Hạn mức AI', { size: 15, weight: 600 }));
        head.add_child(K.label('còn lại', { size: 13, color: 'dim', expand: true }));
        this._reload = K.iconButton('view-refresh-symbolic', {
            size: 30, iconSize: 16, name: 'smooth-pro-ai-refresh', accessible: 'Làm mới', onClick: () => ctx.actions.refreshAi(),
        });
        head.add_child(this._reload);
        head.add_child(K.iconButton('gear', {
            size: 30, iconSize: 16, accessible: 'Cài đặt',
            onClick: () => { ctx.host.close(); spawn('cinnamon-settings extensions'); },
        }));
        this.actor.add_child(head);
        this._list = K.box({ vertical: true, spacing: 10 });
        this.actor.add_child(this._list);
        this._sig = '';
        this._build(ctx.vm());
    }

    _card(p, now) {
        const K = this.K;
        const card = K.box({ vertical: true, style: `background-color: ${K.c('card')}; border-radius: 14px; padding: 12px ${CARD_PAD}px 14px ${CARD_PAD}px;`, name: `smooth-pro-ai-card-${p.id}` });
        const top = K.box({ spacing: 10, style: 'height: 30px;' });
        const mark = K.canvas(28, 28, (cr, w, h) => Glyphs.brand(p.id, cr, w / 2, h / 2, w));
        mark.y_align = Clutter.ActorAlign.CENTER;
        top.add_child(mark);
        top.add_child(K.label(p.name, { size: 14, weight: 600, expand: true }));
        if (p.seen) {
            top.add_child(K.label(ago(now - p.seen), { size: 12, color: 'dim' }));
        }
        card.add_child(top);
        if (!p.windows.length) {
            card.add_child(K.label(p.hint || 'Chưa có số liệu', { size: 12.5, color: 'dim', style: 'margin-top: 6px; height: 22px;' }));
        }
        for (const w of p.windows) {
            const row = K.box({ spacing: 14, style: 'height: 22px; margin-top: 7px;' });
            row.add_child(K.label(w.label, { size: 13, weight: 600, expand: true }));
            const left = w.resetsAt ? w.resetsAt - now : 0;
            if (left > 0) {
                row.add_child(K.label(`đặt lại sau ${helpers.span(left)}`, { size: 12, color: 'dim' }));
            }
            row.add_child(K.label(`${Math.round(w.leftPct)}%`, { size: 13, weight: 600, width: 38, xAlign: Clutter.ActorAlign.END }));
            card.add_child(row);
            const col = w.leftPct > 20 ? K.pal.accent : w.leftPct > 8 ? K.pal.warn : K.pal.bad;
            const at = left > 0 && w.lengthSec ? Math.min(1, left / w.lengthSec) : null;
            const bar = K.canvas(BAR_W, 12, (cr, cw, ch) => {
                const S = K.S;
                const h = 6 * S;
                const y = (ch - h) / 2;
                K.setSource(cr, K.pal.track);
                Glyphs.roundRect(cr, 0, y, cw, h, h / 2);
                cr.fill();
                if (w.leftPct > 0) {
                    K.setSource(cr, col, 1);
                    Glyphs.roundRect(cr, 0, y, Math.max(h, cw * w.leftPct / 100), h, h / 2);
                    cr.fill();
                }
                if (at !== null) {
                    K.setSource(cr, K.pal.text, 0.75);
                    cr.rectangle(Math.min(cw - 2 * S, Math.max(0, cw * at - S)), (ch - 10 * S) / 2, 2 * S, 10 * S);
                    cr.fill();
                }
            });
            card.add_child(bar);
        }
        return card;
    }

    _build(vm) {
        const now = Math.floor(Date.now() / 1000);
        const sig = JSON.stringify([vm.ai, Math.floor(now / 60)]);
        this._reload.opacity = vm.aiBusy ? 110 : 255;
        if (sig === this._sig) {
            return false;
        }
        this._sig = sig;
        this._list.destroy_all_children();
        for (const p of vm.ai || []) {
            this._list.add_child(this._card(p, now));
        }
        return true;
    }

    refresh(vm) {
        if (this._build(vm)) {
            this.ctx.host.relayout(this);
        }
    }

    destroy() {
        this.actor.destroy();
    }
}

module.exports = { build: ctx => new AiView(ctx) };
