'use strict';
// Top processes (CPU share / RSS) and mounted disks from /proc.
// Pure parsing helpers are node-testable; ProcSampler/readDisks use Gio lazily (GJS only).

const PAGE = 4096;
const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'btrfs', 'xfs', 'f2fs', 'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'zfs', 'jfs', 'reiserfs', 'bcachefs']);

function gi() {
    // eslint-disable-next-line no-undef
    return typeof imports !== 'undefined' ? imports.gi : null;
}

// "/proc/<pid>/stat" -> {pid, comm, ticks, rss} | null. comm may contain spaces/parens.
function parseProcStat(text) {
    if (typeof text !== 'string') {
        return null;
    }
    const open = text.indexOf('(');
    const close = text.lastIndexOf(')');
    if (open < 0 || close < open) {
        return null;
    }
    const pid = Number(text.slice(0, open).trim());
    const comm = text.slice(open + 1, close);
    const f = text.slice(close + 2).trim().split(/\s+/);
    // after ')' : state(0) ppid(1) ... utime(11) stime(12) ... rss(21)
    const utime = Number(f[11]);
    const stime = Number(f[12]);
    const rss = Number(f[21]);
    if (!Number.isFinite(pid) || !Number.isFinite(utime) || !Number.isFinite(stime)) {
        return null;
    }
    return { pid, comm, ticks: utime + stime, rss: Number.isFinite(rss) ? rss * PAGE : 0 };
}

// "/proc/stat" -> total jiffies of the "cpu" line
function totalJiffies(text) {
    const line = String(text || '').split('\n').find(l => /^cpu\s/.test(l));
    if (!line) {
        return 0;
    }
    return line.trim().split(/\s+/).slice(1, 9).map(Number).filter(Number.isFinite).reduce((a, b) => a + b, 0);
}

// Group by command name; cpu = share of the whole machine over the interval (0..1).
function aggregate(prev, cur, totalDelta) {
    const groups = new Map();
    for (const p of cur) {
        if (!p) {
            continue;
        }
        const before = prev ? prev.get(p.pid) : undefined;
        const d = before !== undefined && p.ticks >= before ? p.ticks - before : 0;
        const g = groups.get(p.comm) || { name: p.comm, cpu: 0, rss: 0, pids: [] };
        g.cpu += totalDelta > 0 ? d / totalDelta : 0;
        g.rss += p.rss;
        g.pids.push(p.pid);
        groups.set(p.comm, g);
    }
    return Array.from(groups.values());
}

function topBy(list, key, n = 6) {
    return list
        .filter(p => p[key] > 0)
        .sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name))
        .slice(0, n);
}

// "/proc/mounts" -> [{dev, mount, fs}] real filesystems the user cares about
function parseMounts(text) {
    const out = [];
    const seen = new Set();
    for (const line of String(text || '').split('\n')) {
        const [dev, rawMount, fs] = line.split(/\s+/);
        if (!dev || !rawMount || !REAL_FS.has(fs)) {
            continue;
        }
        const mount = rawMount.replace(/\\040/g, ' ');
        if (mount.startsWith('/snap') || mount.startsWith('/var/') || mount.startsWith('/boot') && mount !== '/boot' || seen.has(dev)) {
            continue;
        }
        if (mount !== '/' && !/^\/(home|boot|media|mnt|run\/media|data|srv)(\/|$)/.test(mount)) {
            continue;
        }
        seen.add(dev);
        out.push({ dev, mount, fs });
    }
    out.sort((a, b) => (a.mount === '/' ? -1 : b.mount === '/' ? 1 : a.mount.localeCompare(b.mount)));
    return out;
}

function mountLabel(m) {
    if (m.mount === '/') {
        return 'Hệ thống';
    }
    if (m.mount === '/home') {
        return 'Thư mục nhà';
    }
    const last = m.mount.slice(m.mount.lastIndexOf('/') + 1);
    return last || m.mount;
}

const TOP = 24; // the views merge names that belong to one app

class ProcSampler {
    constructor() {
        const { Gio } = gi();
        this._Gio = Gio;
        this._GLib = gi().GLib;
        this._decoder = new TextDecoder('utf-8');
        this._prev = null;
        this._prevTotal = 0;
        this._listeners = new Set();
        this._timerId = 0;
        this._busy = false;
        this._cancellable = new Gio.Cancellable();
        this.top = { cpu: [], rss: [] };
        this._destroyed = false;
    }

    // onUpdate({cpu:[...], rss:[...]}); returns a token for unsubscribe()
    subscribe(onUpdate) {
        this._listeners.add(onUpdate);
        if (!this._timerId) {
            this._sample();
            // a quick second sample so the first numbers appear fast
            this._timerId = this._GLib.timeout_add(this._GLib.PRIORITY_DEFAULT, 700, () => {
                this._sample();
                this._timerId = this._GLib.timeout_add(this._GLib.PRIORITY_DEFAULT, 2000, () => {
                    this._sample();
                    return this._GLib.SOURCE_CONTINUE;
                });
                return this._GLib.SOURCE_REMOVE;
            });
        }
        return onUpdate;
    }

    unsubscribe(token) {
        this._listeners.delete(token);
        if (this._listeners.size === 0) {
            this._stop();
        }
    }

    _stop() {
        if (this._timerId) {
            this._GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
    }

    _read(path, cb) {
        const Gio = this._Gio;
        Gio.File.new_for_path(path).load_contents_async(this._cancellable, (f, res) => {
            let text = null;
            try {
                const [ok, bytes] = f.load_contents_finish(res);
                if (ok) {
                    text = this._decoder.decode(bytes);
                }
            } catch (_e) {
                // process vanished / cancelled
            }
            cb(text);
        });
    }

    _sample() {
        if (this._busy || this._destroyed) {
            return;
        }
        this._busy = true;
        const Gio = this._Gio;
        const GLib = this._GLib;
        const dir = Gio.File.new_for_path('/proc');
        dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable, (d, res) => {
            let en;
            try {
                en = d.enumerate_children_finish(res);
            } catch (_e) {
                this._busy = false;
                return;
            }
            const pids = [];
            const next = () => {
                en.next_files_async(512, GLib.PRIORITY_DEFAULT, this._cancellable, (e2, r2) => {
                    let infos = [];
                    try {
                        infos = e2.next_files_finish(r2);
                    } catch (_e) {
                        this._busy = false;
                        return;
                    }
                    if (!infos.length) {
                        try {
                            en.close(null);
                        } catch (_e) {
                            // ignore
                        }
                        this._readAll(pids);
                        return;
                    }
                    for (const i of infos) {
                        const n = i.get_name();
                        if (/^\d+$/.test(n)) {
                            pids.push(n);
                        }
                    }
                    next();
                });
            };
            next();
        });
    }

    _readAll(pids) {
        if (this._destroyed) {
            return;
        }
        this._read('/proc/stat', statText => {
            const total = totalJiffies(statText);
            const cur = [];
            let pending = pids.length;
            const done = () => {
                if (this._destroyed) {
                    return;
                }
                const delta = this._prevTotal ? total - this._prevTotal : 0;
                const groups = aggregate(this._prev, cur, delta);
                if (this._prev) {
                    this.top.cpu = topBy(groups, 'cpu', TOP);
                }
                this.top.rss = topBy(groups, 'rss', TOP);
                this._prev = new Map(cur.map(p => [p.pid, p.ticks]));
                this._prevTotal = total;
                this._busy = false;
                for (const l of Array.from(this._listeners)) {
                    try {
                        l(this.top);
                    } catch (e) {
                        global.logError(e);
                    }
                }
            };
            if (!pending) {
                done();
                return;
            }
            for (const pid of pids) {
                this._read(`/proc/${pid}/stat`, text => {
                    const p = parseProcStat(text);
                    if (p && p.rss > 0) {
                        cur.push(p);
                    }
                    if (--pending === 0) {
                        done();
                    }
                });
            }
        });
    }

    destroy() {
        this._destroyed = true;
        this._stop();
        this._listeners.clear();
        this._cancellable.cancel();
    }
}

// Async: cb([{label, mount, size, free}])
function readDisks(cancellable, cb) {
    const { Gio } = gi();
    const decoder = new TextDecoder('utf-8');
    Gio.File.new_for_path('/proc/mounts').load_contents_async(cancellable, (f, res) => {
        let mounts = [];
        try {
            const [ok, bytes] = f.load_contents_finish(res);
            if (ok) {
                mounts = parseMounts(decoder.decode(bytes)).slice(0, 5);
            }
        } catch (_e) {
            cb([]);
            return;
        }
        if (!mounts.length) {
            cb([]);
            return;
        }
        const out = new Array(mounts.length).fill(null);
        let pending = mounts.length;
        mounts.forEach((m, i) => {
            Gio.File.new_for_path(m.mount).query_filesystem_info_async('filesystem::size,filesystem::free', 0, cancellable, (file, r) => {
                try {
                    const info = file.query_filesystem_info_finish(r);
                    const size = info.get_attribute_uint64('filesystem::size');
                    const free = info.get_attribute_uint64('filesystem::free');
                    if (size > 0) {
                        out[i] = { label: mountLabel(m), mount: m.mount, size, free };
                    }
                } catch (_e) {
                    // unreadable mount
                }
                if (--pending === 0) {
                    cb(out.filter(Boolean));
                }
            });
        });
    });
}

module.exports = { parseProcStat, totalJiffies, aggregate, topBy, parseMounts, mountLabel, ProcSampler, readDisks };
