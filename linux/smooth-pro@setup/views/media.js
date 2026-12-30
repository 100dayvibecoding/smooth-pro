'use strict';
// The music card (Home and the music panel). Its colours come from the album art.

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Pal = require('./palette');
const U = require('./views/util');

const ART = 92;
const W = 432;
const PAD = 18;

// Dominant colour of an art file -> cb({h}|null); remembered per file for the session.
function artTint(host, url, cb) {
    if (!url) {
        cb(null);
        return;
    }
    if (host.artTints.has(url)) {
        cb(host.artTints.get(url));
        return;
    }
    const done = v => {
        if (host.artTints.size > 40) {
            host.artTints.clear();
        }
        host.artTints.set(url, v);
        cb(v);
    };
    Gio.File.new_for_uri(url).read_async(0, null, (f, res) => {
        let stream;
        try {
            stream = f.read_finish(res);
        } catch (_e) {
            done(null);
            return;
        }
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 32, 32, false, null, (_o, r) => {
            let tint = null;
            try {
                const pb = GdkPixbuf.Pixbuf.new_from_stream_finish(r);
                const src = pb.get_pixels();
                const n = pb.get_n_channels();
                const stride = pb.get_rowstride();
                const px = new Uint8Array(pb.get_width() * pb.get_height() * 4);
                let o = 0;
                for (let y = 0; y < pb.get_height(); y++) {
                    for (let x = 0; x < pb.get_width(); x++) {
                        const i = y * stride + x * n;
                        px[o++] = src[i];
                        px[o++] = src[i + 1];
                        px[o++] = src[i + 2];
                        px[o++] = 255;
                    }
                }
                const c = Pal.accentFromPixels(px);
                tint = c ? { h: Pal.hsl(c)[0] } : null;
            } catch (_e) {
                tint = null;
            }
            stream.close_async(0, null, null);
            done(tint);
        });
    });
}

// -> {actor, update(player, posSec)}
function buildMedia(ctx, width) {
    const K = ctx.kit;
    let alive = true;
    const dress = tint => {
        const a = tint ? Pal.fromHsl(tint.h, 0.24, K.dark ? 0.185 : 0.84) : ctx.pal.card;
        const b = tint ? Pal.fromHsl(tint.h, 0.12, K.dark ? 0.125 : 0.90) : ctx.pal.card;
        return `spacing: 14px; width: ${width - 24}px; height: 92px; padding: 12px; border-radius: 14px; background-gradient-direction: horizontal; `
            + `background-gradient-start: ${Pal.css(a)}; background-gradient-end: ${Pal.css(b)};`;
    };
    const card = K.box({ style: dress(null), name: 'smooth-pro-media-card' });
    card.connect('destroy', () => {
        alive = false;
    });
    const artHolder = K.bin(null, { style: `width: ${ART}px; height: ${ART}px;`, fill: true, yAlign: Clutter.ActorAlign.CENTER });
    card.add_child(artHolder);
    const RW = width - 24 - ART - 14;
    const right = K.box({ vertical: true, style: `width: ${RW}px;` });
    const title = K.label('', { size: 14, weight: 600, name: 'smooth-pro-title', style: 'margin-top: 2px;' });
    const artist = K.label('', { size: 13, color: 'dim' });
    right.add_child(title);
    right.add_child(artist);
    const prog = K.progress({ width: RW, height: 3, onSeek: r => ctx.actions.seek(r) });
    prog.actor.style += 'margin-top: 4px;';
    right.add_child(prog.actor);
    right.add_child(new St.Widget({ y_expand: true }));
    const keys = K.box({ style: 'height: 32px;' });
    const tLeft = K.label('0:00', { size: 12, color: 'dim', width: 56 });
    const tRight = K.label('0:00', { size: 12, color: 'dim', width: 56, xAlign: Clutter.ActorAlign.END });
    const transport = K.box({ spacing: 14, expand: true, xAlign: Clutter.ActorAlign.CENTER });
    const skip = (icon, name, fn) => K.iconButton(icon, { size: 32, iconSize: 18, color: 'text', name, onClick: fn });
    transport.add_child(skip('prev', 'smooth-pro-prev', () => ctx.actions.prev()));
    const playIcon = K.glyph('play', 17, K.dark ? '#111114' : '#ffffff');
    transport.add_child(K.button({
        child: playIcon,
        style: `width: 32px; height: 32px; background-color: ${K.c('text')};`,
        hover: `background-color: ${K.c('text', 0.85)};`,
        radius: 16, name: 'smooth-pro-play', press: 0.88,
        onClick: () => ctx.actions.playPause(),
    }));
    transport.add_child(skip('next', 'smooth-pro-next', () => ctx.actions.next()));
    keys.add_child(tLeft);
    keys.add_child(transport);
    keys.add_child(tRight);
    right.add_child(keys);
    card.add_child(right);

    let lastArt = null;
    const update = (player, pos) => {
        const p = player || {};
        title.set_text(p.title || 'Đang phát');
        artist.set_text(p.artist || '');
        if (p.artUrl !== lastArt) {
            lastArt = p.artUrl;
            artHolder.set_child(K.art(p.artUrl || '', ART, 12));
            artTint(ctx.host, p.artUrl, tint => {
                if (!alive || p.artUrl !== lastArt) {
                    return;
                }
                card.set_style(dress(tint));
                const c = tint ? Pal.css(Pal.fromHsl(tint.h, 0.62, K.dark ? 0.74 : 0.42)) : K.c('accent');
                prog.tint(c, c);
            });
        }
        const len = Number(p.lengthSec) || 0;
        prog.set(len > 0 ? pos / len : 0);
        tLeft.set_text(U.mediaTime(pos));
        tRight.set_text(len > 0 ? U.mediaTime(len) : '--:--');
        playIcon.setGlyph(p.status === 'Playing' ? 'pause' : 'play');
    };
    return { actor: card, update };
}

class MediaView {
    constructor(ctx) {
        const K = ctx.kit;
        this._K = K;
        this._ctx = ctx;
        this.actor = K.box({ vertical: true, name: 'smooth-pro-media-popover', style: `width: ${W - 2 * PAD}px; padding: ${PAD}px;` });
        this._media = null;
        this.refresh(ctx.vm());
    }

    refresh(vm) {
        if (vm.player && !this._media) {
            this.actor.destroy_all_children();
            this._media = buildMedia(this._ctx, W - 2 * PAD);
            this.actor.add_child(this._media.actor);
        } else if (!vm.player && !this.actor.get_n_children()) {
            this.actor.add_child(this._K.label('Không có gì đang phát', { size: 13, color: 'dim', style: 'height: 80px;', xAlign: Clutter.ActorAlign.CENTER }));
        }
        if (vm.player) {
            this._media.update(vm.player, vm.mediaPos);
        }
    }

    destroy() {
        this.actor.destroy();
    }
}

module.exports = { buildMedia, build: ctx => new MediaView(ctx) };
