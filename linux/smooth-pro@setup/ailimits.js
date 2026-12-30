'use strict';
// Remaining AI plan limits, from what is already on this machine. No token is read and nothing is
// invented: Claude Code's own cached /usage, the newest Codex session file, and `agy usage --json`.
// The parsers are pure (node-testable).

const DAY = 86400;
const LOCAL_SEC = 120;
const AGY_SEC = 600;
const AGY_KILL_SEC = 45;
const HINTS = {
    claude: 'Gõ /usage trong Claude Code để có số liệu',
    codex: 'Chưa có phiên Codex nào ghi hạn mức',
    antigravity: 'Chưa đọc được từ lệnh agy',
};

function pct(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
}

function unix(v) {
    if (typeof v === 'number') {
        return v > 1e11 ? Math.floor(v / 1000) : Math.floor(v);
    }
    const t = Date.parse(v || '');
    return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}

// A window that has been reset since it was read says nothing about now.
function live(windows, now) {
    return windows.filter(w => w.leftPct !== null && (!w.resetsAt || w.resetsAt > now));
}

function parseClaude(text, now) {
    let d;
    try {
        d = JSON.parse(text);
    } catch (_e) {
        return null;
    }
    const c = d && d.cachedUsageUtilization;
    const mine = d && d.oauthAccount && d.oauthAccount.accountUuid;
    if (!c || !c.utilization || !c.accountUuid || c.accountUuid !== mine) {
        return null;
    }
    const pick = (key, label, lengthSec) => {
        const w = c.utilization[key];
        const used = w ? pct(w.utilization) : null;
        return used === null ? null : { label, leftPct: 100 - used, resetsAt: unix(w.resets_at), lengthSec };
    };
    const windows = live([pick('five_hour', 'Phiên', 5 * 3600), pick('seven_day', 'Tuần', 7 * DAY)].filter(Boolean), now);
    return windows.length ? { seen: unix(c.fetchedAtMs), windows } : null;
}

function parseCodex(jsonl, seen, now) {
    const lines = String(jsonl || '').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"rate_limits"')) {
            continue;
        }
        let v;
        try {
            v = JSON.parse(lines[i]);
        } catch (_e) {
            continue;
        }
        const l = (v.payload && v.payload.rate_limits) || v.rate_limits;
        if (!l) {
            continue;
        }
        const windows = live(['primary', 'secondary'].map((k, n) => {
            const w = l[k];
            const used = w ? pct(w.used_percent) : null;
            if (used === null) {
                return null;
            }
            const lengthSec = w.window_minutes ? w.window_minutes * 60 : n ? 7 * DAY : 5 * 3600;
            const resetsAt = w.resets_at ? unix(w.resets_at) : w.resets_in_seconds ? seen + w.resets_in_seconds : 0;
            return { label: lengthSec > DAY ? 'Tuần' : 'Phiên', leftPct: 100 - used, resetsAt, lengthSec };
        }).filter(Boolean), now);
        return windows.length ? { seen, windows } : null;
    }
    return null;
}

function parseAgy(text, now) {
    let d;
    try {
        d = JSON.parse(text);
    } catch (_e) {
        return null;
    }
    const groups = d && d.command && d.command.name === 'usage' && d.command.data && d.command.data.groups;
    if (!Array.isArray(groups)) {
        return null;
    }
    const windows = [];
    for (const g of groups) {
        const name = g.name === 'Gemini Models' ? 'Gemini' : g.name === 'Claude and GPT models' ? 'Claude & GPT' : String(g.name || '');
        const own = (g.buckets || []).map(b => {
            const short = b.window === '5h';
            const f = Number(b.remaining_fraction);
            return {
                label: `${name} · ${short ? '5h' : b.window === 'weekly' ? '7d' : b.window}`,
                leftPct: b.remaining_fraction === undefined || !Number.isFinite(f) ? null : pct(f * 100),
                resetsAt: unix(b.reset_time),
                lengthSec: short ? 5 * 3600 : 7 * DAY,
            };
        }).sort((a, b) => a.lengthSec - b.lengthSec);
        windows.push(...own);
    }
    const ok = live(windows, now);
    return ok.length ? { seen: now, windows: ok } : null;
}

// What the disc on the bar shows: the tightest window (for Antigravity, of its own Gemini models).
function mainLeft(plan) {
    const ws = plan.windows || [];
    const own = plan.id === 'antigravity' ? ws.filter(w => w.label.startsWith('Gemini')) : ws;
    const list = own.length ? own : ws;
    return list.length ? Math.min(...list.map(w => w.leftPct)) : null;
}

class AiLimits {
    constructor(onChange) {
        const { Gio, GLib } = imports.gi;
        this._Gio = Gio;
        this._GLib = GLib;
        this._onChange = onChange;
        this._cancel = new Gio.Cancellable();
        this._decoder = new TextDecoder('utf-8');
        this._destroyed = false;
        this._proc = null;
        this._killId = 0;
        this._agyAt = 0;
        this.busy = false;
        this.data = [['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity']]
            .map(([id, name]) => ({ id, name, seen: 0, hint: HINTS[id], windows: [] }));
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, LOCAL_SEC, () => {
            this._poll();
            return GLib.SOURCE_CONTINUE;
        });
        this._poll();
    }

    _now() {
        return Math.floor(Date.now() / 1000);
    }

    _poll() {
        this._readClaude();
        this._readCodex();
        if (this._now() - this._agyAt >= AGY_SEC) {
            this._readAgy();
        }
    }

    // From the refresh button, or a panel being opened.
    refresh(force = true) {
        this._readClaude();
        this._readCodex();
        if (force || this._now() - this._agyAt > 60) {
            this._readAgy();
        }
    }

    _set(id, plan) {
        if (this._destroyed) {
            return;
        }
        this.data = this.data.map(p => (p.id !== id ? p : plan
            ? { ...p, seen: plan.seen, windows: plan.windows, hint: null }
            : { ...p, seen: 0, windows: [], hint: HINTS[id] }));
        if (this._onChange) {
            this._onChange();
        }
    }

    _read(path, cb) {
        this._Gio.File.new_for_path(path).load_contents_async(this._cancel, (f, res) => {
            let text = null;
            try {
                text = this._decoder.decode(f.load_contents_finish(res)[1]);
            } catch (_e) {
                // Not installed, or gone.
            }
            if (!this._destroyed) {
                cb(text);
            }
        });
    }

    _readClaude() {
        this._read(this._GLib.build_filenamev([this._GLib.get_home_dir(), '.claude.json']), t => {
            this._set('claude', t ? parseClaude(t, this._now()) : null);
        });
    }

    // Newest entry of a folder by name (Codex files its sessions under YYYY/MM/DD).
    _newest(path, wantDir, cb) {
        const dir = this._Gio.File.new_for_path(path);
        dir.enumerate_children_async('standard::name,standard::type', 0, this._GLib.PRIORITY_LOW, this._cancel, (d, r) => {
            let en;
            try {
                en = d.enumerate_children_finish(r);
            } catch (_e) {
                cb(null);
                return;
            }
            en.next_files_async(500, this._GLib.PRIORITY_LOW, this._cancel, (e2, r2) => {
                let best = null;
                try {
                    for (const i of e2.next_files_finish(r2)) {
                        const isDir = i.get_file_type() === this._Gio.FileType.DIRECTORY;
                        const n = i.get_name();
                        if (isDir === wantDir && (wantDir || n.endsWith('.jsonl')) && (!best || n > best)) {
                            best = n;
                        }
                    }
                } catch (_e) {
                    best = null;
                }
                e2.close_async(this._GLib.PRIORITY_LOW, null, null);
                cb(best ? `${path}/${best}` : null);
            });
        });
    }

    _readCodex() {
        const step = (path, depth) => {
            if (this._destroyed) {
                return;
            }
            if (!path) {
                this._set('codex', null);
            } else if (depth > 0) {
                this._newest(path, true, p => step(p, depth - 1));
            } else {
                this._newest(path, false, file => {
                    if (!file) {
                        this._set('codex', null);
                        return;
                    }
                    this._Gio.File.new_for_path(file).query_info_async('time::modified', 0, this._GLib.PRIORITY_LOW, this._cancel, (f, res) => {
                        let seen = this._now();
                        try {
                            seen = f.query_info_finish(res).get_attribute_uint64('time::modified');
                        } catch (_e) {
                            // Keep now.
                        }
                        this._read(file, t => this._set('codex', t ? parseCodex(t, seen, this._now()) : null));
                    });
                });
            }
        };
        step(this._GLib.build_filenamev([this._GLib.get_home_dir(), '.codex', 'sessions']), 3);
    }

    _readAgy() {
        if (this._proc || this._destroyed) {
            return;
        }
        const local = this._GLib.build_filenamev([this._GLib.get_home_dir(), '.local', 'bin', 'agy']);
        const bin = this._GLib.find_program_in_path('agy')
            || (this._GLib.file_test(local, this._GLib.FileTest.IS_EXECUTABLE) ? local : null);
        this._agyAt = this._now();
        if (!bin) {
            this._set('antigravity', null);
            return;
        }
        const F = this._Gio.SubprocessFlags;
        try {
            this._proc = this._Gio.Subprocess.new([bin, 'usage', '--json'], F.STDOUT_PIPE | F.STDERR_SILENCE);
        } catch (_e) {
            this._proc = null;
            return;
        }
        this.busy = true;
        this._killId = this._GLib.timeout_add_seconds(this._GLib.PRIORITY_LOW, AGY_KILL_SEC, () => {
            this._killId = 0;
            if (this._proc) {
                this._proc.force_exit();
            }
            return this._GLib.SOURCE_REMOVE;
        });
        this._proc.communicate_utf8_async(null, this._cancel, (p, res) => {
            let out = null;
            try {
                out = p.communicate_utf8_finish(res)[1];
            } catch (_e) {
                out = null;
            }
            this._proc = null;
            this.busy = false;
            if (this._killId) {
                this._GLib.Source.remove(this._killId);
                this._killId = 0;
            }
            if (this._destroyed) {
                return;
            }
            const plan = out ? parseAgy(out, this._now()) : null;
            const old = this.data.find(d => d.id === 'antigravity');
            // One failed call does not wipe a reading that is still valid.
            if (plan || !live(old.windows, this._now()).length) {
                this._set('antigravity', plan);
            } else if (this._onChange) {
                this._onChange();
            }
        });
    }

    destroy() {
        this._destroyed = true;
        this._onChange = null;
        for (const k of ['_timer', '_killId']) {
            if (this[k]) {
                this._GLib.Source.remove(this[k]);
                this[k] = 0;
            }
        }
        if (this._proc) {
            this._proc.force_exit();
        }
        this._cancel.cancel();
    }
}

module.exports = { AiLimits, parseClaude, parseCodex, parseAgy, mainLeft };
