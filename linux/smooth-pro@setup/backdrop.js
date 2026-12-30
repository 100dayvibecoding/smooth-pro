'use strict';
// The wallpaper, blurred once, and the accent taken from it (upstream "wallpaper backdrop").
// Watches org.cinnamon.desktop.background; builds ~/.cache/smooth-pro-linux/backdrop-<sha1>.png at
// primary-monitor size plus a quarter-size twin (`thumb`) that Glass paints with Cairo.
// Everything slow runs in GdkPixbuf worker threads or small idle steps, so no frame stalls.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const { rgb, accentFromPixels, FALLBACK_ACCENT } = require('./palette');

const SCHEMA = 'org.cinnamon.desktop.background';
const QUARTER = 4;   // thumb = monitor / 4
const BLUR = 24;     // blur pass = down to monitor / 24, back up

function cacheDir() {
    return GLib.build_filenamev([GLib.get_user_cache_dir(), 'smooth-pro-linux']);
}

function primaryMonitor() {
    try {
        const m = imports.ui.main.layoutManager.primaryMonitor;
        if (m)
            return { x: m.x, y: m.y, width: m.width, height: m.height };
    } catch (e) {
        // not in Cinnamon (tests)
    }
    return { x: 0, y: 0, width: 1920, height: 1080 };
}

function log(msg) {
    if (typeof global !== 'undefined' && global.log)
        global.log('smooth-pro backdrop: ' + msg);
    else
        print('smooth-pro backdrop: ' + msg);
}

// RGBA bytes of a pixbuf, whatever its channels and rowstride.
function rgbaOf(pix) {
    const w = pix.get_width(), h = pix.get_height();
    const n = pix.get_n_channels(), rs = pix.get_rowstride();
    const src = pix.get_pixels();
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const s = y * rs + x * n, d = (y * w + x) * 4;
            out[d] = src[s];
            out[d + 1] = src[s + 1];
            out[d + 2] = src[s + 2];
            out[d + 3] = n === 4 ? src[s + 3] : 255;
        }
    }
    return out;
}

function parseColor(s) {
    try {
        const m = /^#?([0-9a-f]{6})/i.exec(String(s || '').trim());
        if (m)
            return rgb('#' + m[1]);
        const l = /^#?([0-9a-f]{12})/i.exec(String(s || '').trim()); // #rrrrggggbbbb
        if (l)
            return rgb('#' + l[1].slice(0, 2) + l[1].slice(4, 6) + l[1].slice(8, 10));
    } catch (e) {
        // fall through
    }
    return rgb(0x1b1d24);
}

function toByte(v) {
    return Math.max(0, Math.min(255, Math.round(v * 255)));
}

function fillPixel(c) {
    return ((toByte(c.r) << 24) | (toByte(c.g) << 16) | (toByte(c.b) << 8) | 0xff) >>> 0;
}

class Backdrop {
    constructor(onChange, opts = {}) {
        this._onChange = onChange || null;
        this._opts = opts;
        this._gen = 0;
        this._sources = new Set();
        this._cancel = null;
        this._destroyed = false;
        const mon = opts.monitor || primaryMonitor();
        this._info = { path: null, thumb: null, monitor: mon, accent: FALLBACK_ACCENT, solid: null, uri: null };

        this._settings = opts.settings || new Gio.Settings({ schema_id: SCHEMA });
        this._settingsIds = ['picture-uri', 'picture-options', 'primary-color'].map(k =>
            this._settings.connect('changed::' + k, () => this._queue()));
        this._monId = 0;
        if (!opts.monitor) {
            try {
                const lm = imports.ui.main.layoutManager;
                this._monId = lm.connect('monitors-changed', () => this._queue());
                this._lm = lm;
            } catch (e) {
                this._lm = null;
            }
        }
        // A cached result is there at once: the first frame already has glass.
        const job = this._describe();
        if (job && job.kind === 'image' && this._fromCache(job)) {
            this._info = this._infoFor(job, this._readMeta(job));
        } else {
            this._queue(0);
        }
    }

    get info() {
        return this._info;
    }

    // ── jobs ──
    _describe() {
        const mon = this._opts.monitor || primaryMonitor();
        const uri = this._settings.get_string('picture-uri');
        const mode = this._settings.get_string('picture-options');
        const bg = parseColor(this._settings.get_string('primary-color'));
        const base = { mon, uri, mode, bg };
        if (!uri || mode === 'none')
            return { ...base, kind: 'solid' };
        let file, path;
        try {
            file = Gio.File.new_for_uri(uri);
            path = file.get_path();
        } catch (e) {
            path = null;
        }
        if (!path || !GLib.file_test(path, GLib.FileTest.EXISTS))
            return { ...base, kind: 'solid' };
        let mtime = 0;
        try {
            const fi = file.query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
            mtime = fi.get_attribute_uint64('time::modified');
        } catch (e) {
            mtime = 0;
        }
        const key = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1,
            `${uri}|${mtime}|${mon.width}x${mon.height}|${mode}|${this._settings.get_string('primary-color')}|v2`, -1);
        const dir = cacheDir();
        return {
            ...base, kind: 'image', file, src: path, key, dir,
            full: GLib.build_filenamev([dir, `backdrop-${key}.png`]),
            thumb: GLib.build_filenamev([dir, `backdrop-${key}-q.png`]),
            meta: GLib.build_filenamev([dir, `backdrop-${key}.json`]),
        };
    }

    _fromCache(job) {
        return [job.full, job.thumb, job.meta].every(p => GLib.file_test(p, GLib.FileTest.EXISTS));
    }

    _readMeta(job) {
        try {
            const [ok, bytes] = GLib.file_get_contents(job.meta);
            if (ok) {
                const m = JSON.parse(new TextDecoder().decode(bytes));
                if (m && m.accent)
                    return m.accent ? { r: m.accent.r, g: m.accent.g, b: m.accent.b, a: 1 } : null;
                return null;
            }
        } catch (e) {
            // rebuild
        }
        return null;
    }

    _infoFor(job, accent) {
        return {
            path: job.full, thumb: job.thumb, monitor: { ...job.mon },
            accent: accent || FALLBACK_ACCENT, solid: null, uri: job.uri,
        };
    }

    _queue(ms = 150) {
        if (this._destroyed)
            return;
        if (this._debounce) {
            GLib.source_remove(this._debounce);
            this._sources.delete(this._debounce);
        }
        this._debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(this._debounce);
            this._debounce = 0;
            this._build();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(this._debounce);
    }

    // Run `fn` in an idle step, unless a newer build started.
    _step(gen, fn) {
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sources.delete(id);
            if (gen === this._gen && !this._destroyed) {
                try {
                    fn();
                } catch (e) {
                    log('step failed: ' + e + '\n' + e.stack);
                    this._solid(gen, this._describe());
                }
            }
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
    }

    _emit(info) {
        this._info = info;
        if (this._onChange) {
            try {
                this._onChange(info);
            } catch (e) {
                log('onChange: ' + e + '\n' + e.stack);
            }
        }
    }

    _solid(gen, job) {
        if (gen !== this._gen)
            return;
        const bg = job ? job.bg : rgb(0x1b1d24);
        const px = new Uint8Array(16);
        for (let i = 0; i < 4; i++)
            px.set([toByte(bg.r), toByte(bg.g), toByte(bg.b), 255], i * 4);
        const accent = accentFromPixels(px) || FALLBACK_ACCENT;
        this._emit({ path: null, thumb: null, monitor: job ? { ...job.mon } : this._info.monitor, accent, solid: bg, uri: job ? job.uri : null });
    }

    _build() {
        const gen = ++this._gen;
        if (this._cancel) {
            this._cancel.cancel();
            this._cancel = null;
        }
        let job;
        try {
            job = this._describe();
        } catch (e) {
            log('describe: ' + e);
            job = null;
        }
        if (!job || job.kind === 'solid') {
            this._solid(gen, job);
            return;
        }
        if (this._fromCache(job)) {
            const accent = this._readMeta(job);
            if (accent) {
                this._emit(this._infoFor(job, accent));
                return;
            }
        }
        GLib.mkdir_with_parents(job.dir, 0o755);
        const W = job.mon.width, H = job.mon.height;
        const qw = Math.max(16, Math.round(W / QUARTER)), qh = Math.max(16, Math.round(H / QUARTER));
        let iw = 0, ih = 0;
        try {
            const r = GdkPixbuf.Pixbuf.get_file_info(job.src);
            iw = r[1]; ih = r[2];
        } catch (e) {
            iw = 0;
        }
        if (!iw || !ih) {
            log('unreadable wallpaper ' + job.src);
            this._solid(gen, job);
            return;
        }
        // Decode (in a worker thread) at the size needed for the quarter canvas.
        const mode = job.mode;
        let dw, dh;
        if (mode === 'stretched') {
            dw = qw; dh = qh;
        } else if (mode === 'scaled') {
            const k = Math.min(qw / iw, qh / ih);
            dw = Math.max(1, Math.round(iw * k)); dh = Math.max(1, Math.round(ih * k));
        } else if (mode === 'centered' || mode === 'wallpaper') {
            dw = Math.max(1, Math.round(iw / QUARTER)); dh = Math.max(1, Math.round(ih / QUARTER));
        } else { // zoom, spanned, anything else: cover
            const k = Math.max(qw / iw, qh / ih);
            dw = Math.max(qw, Math.ceil(iw * k)); dh = Math.max(qh, Math.ceil(ih * k));
        }
        const cancel = new Gio.Cancellable();
        this._cancel = cancel;
        let stream;
        try {
            stream = job.file.read(cancel);
        } catch (e) {
            log('read: ' + e);
            this._solid(gen, job);
            return;
        }
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, dw, dh, mode !== 'stretched', cancel, (_o, res) => {
            let pix = null;
            try {
                pix = GdkPixbuf.Pixbuf.new_from_stream_finish(res);
            } catch (e) {
                if (!cancel.is_cancelled())
                    log('decode: ' + e);
            }
            try {
                stream.close(null);
            } catch (e) {
                // ignore
            }
            if (gen !== this._gen || this._destroyed)
                return;
            if (!pix) {
                this._solid(gen, job);
                return;
            }
            this._step(gen, () => this._compose(gen, job, pix, qw, qh));
        });
    }

    _compose(gen, job, pix, qw, qh) {
        const mode = job.mode;
        const pw = pix.get_width(), ph = pix.get_height();
        let canvas;
        if (mode === 'zoom' || mode === 'spanned' || !['stretched', 'scaled', 'centered', 'wallpaper'].includes(mode)) {
            const ox = Math.max(0, Math.floor((pw - qw) / 2)), oy = Math.max(0, Math.floor((ph - qh) / 2));
            canvas = pix.new_subpixbuf(ox, oy, Math.min(qw, pw), Math.min(qh, ph)).copy();
            if (canvas.get_width() !== qw || canvas.get_height() !== qh)
                canvas = canvas.scale_simple(qw, qh, GdkPixbuf.InterpType.BILINEAR);
        } else if (mode === 'stretched') {
            canvas = pw === qw && ph === qh ? pix : pix.scale_simple(qw, qh, GdkPixbuf.InterpType.BILINEAR);
        } else {
            canvas = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, qw, qh);
            canvas.fill(fillPixel(job.bg));
            if (mode === 'wallpaper') {
                for (let y = 0; y < qh; y += ph)
                    for (let x = 0; x < qw; x += pw)
                        pix.copy_area(0, 0, Math.min(pw, qw - x), Math.min(ph, qh - y), canvas, x, y);
            } else {
                const x = Math.round((qw - pw) / 2), y = Math.round((qh - ph) / 2);
                const sx = Math.max(0, -x), sy = Math.max(0, -y);
                const w = Math.min(pw - sx, qw - Math.max(0, x)), h = Math.min(ph - sy, qh - Math.max(0, y));
                if (pix.get_has_alpha())
                    pix.composite(canvas, Math.max(0, x), Math.max(0, y), w, h, x, y, 1, 1, GdkPixbuf.InterpType.NEAREST, 255);
                else
                    pix.copy_area(sx, sy, w, h, canvas, Math.max(0, x), Math.max(0, y));
            }
        }
        this._step(gen, () => {
            const thumb = canvas.scale_simple(64, 64, GdkPixbuf.InterpType.BILINEAR);
            const accent = accentFromPixels(rgbaOf(thumb)) || FALLBACK_ACCENT;
            this._step(gen, () => this._blur(gen, job, canvas, accent));
        });
    }

    _blur(gen, job, canvas, accent) {
        const W = job.mon.width, H = job.mon.height;
        const qw = canvas.get_width(), qh = canvas.get_height();
        const sw = Math.max(2, Math.round(W / BLUR)), sh = Math.max(2, Math.round(H / BLUR));
        const B = GdkPixbuf.InterpType.BILINEAR;
        // Two passes of down/up ≈ gaussian. The second goes through an offset grid so the
        // bilinear seams of the first do not line up.
        let p = canvas.scale_simple(sw, sh, B).scale_simple(qw, qh, B);
        p = p.scale_simple(sw + 1, sh + 1, B).scale_simple(qw, qh, GdkPixbuf.InterpType.HYPER);
        const tmpT = job.thumb + '.tmp';
        p.savev(tmpT, 'png', ['compression'], ['1']);
        GLib.rename(tmpT, job.thumb);
        this._step(gen, () => {
            const full = p.scale_simple(W, H, B);
            const tmp = job.full + '.tmp';
            const out = Gio.File.new_for_path(tmp);
            let stream;
            try {
                stream = out.replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            } catch (e) {
                log('write: ' + e);
                this._solid(gen, job);
                return;
            }
            const cancel = this._cancel;
            full.save_to_streamv_async(stream, 'png', ['compression'], ['1'], cancel, (_o, res) => {
                let ok = false;
                try {
                    ok = GdkPixbuf.Pixbuf.save_to_stream_finish(res);
                } catch (e) {
                    if (!(cancel && cancel.is_cancelled()))
                        log('save: ' + e);
                }
                try {
                    stream.close(null);
                } catch (e) {
                    // ignore
                }
                if (gen !== this._gen || this._destroyed || !ok)
                    return;
                try {
                    GLib.rename(tmp, job.full);
                    const a = { r: accent.r, g: accent.g, b: accent.b };
                    GLib.file_set_contents(job.meta, JSON.stringify({ accent: a, uri: job.uri, mode: job.mode }));
                } catch (e) {
                    log('finish: ' + e);
                    return;
                }
                this._prune(job);
                this._emit(this._infoFor(job, accent));
            });
        });
    }

    // Keep the cache small: only the current wallpaper and two others.
    _prune(job) {
        try {
            const dir = Gio.File.new_for_path(job.dir);
            const en = dir.enumerate_children('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null);
            const groups = new Map();
            let fi;
            while ((fi = en.next_file(null)) !== null) {
                const name = fi.get_name();
                const m = /^backdrop-([0-9a-f]{40})/.exec(name);
                if (!m || m[1] === job.key)
                    continue;
                const t = fi.get_attribute_uint64('time::modified');
                const g = groups.get(m[1]) || { t: 0, names: [] };
                g.t = Math.max(g.t, t);
                g.names.push(name);
                groups.set(m[1], g);
            }
            en.close(null);
            const old = [...groups.values()].sort((a, b) => b.t - a.t).slice(2);
            for (const g of old)
                for (const n of g.names)
                    GLib.unlink(GLib.build_filenamev([job.dir, n]));
        } catch (e) {
            // not important
        }
    }

    destroy() {
        this._destroyed = true;
        this._gen++;
        if (this._cancel) {
            this._cancel.cancel();
            this._cancel = null;
        }
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        this._debounce = 0;
        if (this._settings) {
            for (const id of this._settingsIds)
                this._settings.disconnect(id);
            this._settingsIds = [];
        }
        if (this._lm && this._monId)
            this._lm.disconnect(this._monId);
        this._monId = 0;
        this._lm = null;
        this._onChange = null;
    }
}

module.exports = { Backdrop, cacheDir };
