'use strict';
// Pure helpers for the panels (no gi imports: node-testable).

const WEEKDAY_VI = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

function clampNum(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
}

// Final rect of a panel opened from `anchor` (island rect, stage px).
// Centred over the anchor, `gap` above it, clamped `margin` inside the monitor.
// When there is no room above (anchor in the top half), it opens below.
function panelRect(anchor, size, mon, { gap = 8, margin = 8 } = {}) {
    const w = Math.min(size.w, mon.width - 2 * margin);
    const aboveRoom = anchor.y - gap - (mon.y + margin);
    const belowRoom = mon.y + mon.height - margin - (anchor.y + anchor.h + gap);
    const below = aboveRoom < size.h && belowRoom > aboveRoom;
    const h = Math.max(0, Math.min(size.h, below ? belowRoom : aboveRoom));
    let x = anchor.x + anchor.w / 2 - w / 2;
    x = clampNum(x, mon.x + margin, mon.x + mon.width - margin - w);
    const y = below ? anchor.y + anchor.h + gap : anchor.y - gap - h;
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), below };
}

function pointIn(rect, x, y, pad = 0) {
    return !!rect && x >= rect.x - pad && x <= rect.x + rect.w + pad && y >= rect.y - pad && y <= rect.y + rect.h + pad;
}

// Pointer is "with" a hover popover while inside it, its island, or the gap between them.
function inHoverZone(popover, anchor, x, y, pad = 6) {
    if (pointIn(popover, x, y, pad) || pointIn(anchor, x, y, pad)) {
        return true;
    }
    if (!popover || !anchor) {
        return false;
    }
    // bridge: the strip between the island and the popover, as wide as the island
    const top = Math.min(popover.y + popover.h, anchor.y + anchor.h);
    const bottom = Math.max(popover.y, anchor.y);
    const y0 = Math.min(top, bottom), y1 = Math.max(top, bottom);
    return x >= anchor.x - pad && x <= anchor.x + anchor.w + pad && y >= y0 - pad && y <= y1 + pad;
}

function decodeXml(s) {
    return String(s)
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
        .replace(/&amp;/g, '&');
}

function uriBasename(uri) {
    const clean = String(uri).split(/[?#]/)[0].replace(/\/+$/, '');
    const last = clean.slice(clean.lastIndexOf('/') + 1);
    try {
        return decodeURIComponent(last);
    } catch (_e) {
        return last;
    }
}

// ~/.local/share/recently-used.xbel -> newest first [{uri, name, mime, ts}]
function parseRecentXbel(text, limit = 4) {
    if (typeof text !== 'string' || !text) {
        return [];
    }
    const out = [];
    const re = /<bookmark\b([^>]*)>([\s\S]*?)<\/bookmark>/g;
    let m;
    while ((m = re.exec(text)) !== null) {
        const attrs = m[1];
        const body = m[2];
        const href = /\bhref="([^"]*)"/.exec(attrs);
        if (!href) {
            continue;
        }
        const uri = decodeXml(href[1]);
        if (!uri.startsWith('file://')) {
            continue;
        }
        const times = ['visited', 'modified', 'added']
            .map(k => new RegExp(`\\b${k}="([^"]*)"`).exec(attrs))
            .filter(Boolean)
            .map(x => Date.parse(x[1]))
            .filter(Number.isFinite);
        const ts = times.length ? Math.max(...times) : 0;
        const mime = /<mime:mime-type\s+type="([^"]*)"/.exec(body);
        const name = uriBasename(uri);
        if (!name) {
            continue;
        }
        out.push({ uri, name, mime: mime ? decodeXml(mime[1]) : '', ts });
    }
    out.sort((a, b) => b.ts - a.ts);
    const seen = new Set();
    const res = [];
    for (const it of out) {
        if (seen.has(it.uri)) {
            continue;
        }
        seen.add(it.uri);
        res.push(it);
        if (res.length >= limit) {
            break;
        }
    }
    return res;
}

// "25", "25p", "25 phút", "45m", "1h 30", "1h30m", "1:30", "1 giờ 30" -> minutes (int) | null
function parseTimerInput(text) {
    const s = String(text || '').trim().toLowerCase();
    if (!s) {
        return null;
    }
    let m = /^(\d{1,2}):(\d{1,2})$/.exec(s);
    if (m) {
        const v = Number(m[1]) * 60 + Number(m[2]);
        return v > 0 ? v : null;
    }
    m = /^(?:(\d+(?:[.,]\d+)?)\s*(?:h|giờ|g|tiếng))?\s*(?:(\d+)\s*(?:m|p|ph|phút|min)?)?$/.exec(s);
    if (!m || (!m[1] && !m[2])) {
        return null;
    }
    const hours = m[1] ? Number(m[1].replace(',', '.')) : 0;
    const mins = m[2] ? Number(m[2]) : 0;
    const v = Math.round(hours * 60 + mins);
    return v > 0 && v <= 24 * 60 ? v : null;
}

// "ăn trưa 13:00" -> {title:'ăn trưa', time:'13:00'}; no time -> time ''
function parseAgendaInput(text) {
    const s = String(text || '').trim();
    if (!s) {
        return null;
    }
    const m = /(?:^|\s)(\d{1,2})[:h.](\d{2})(?:\s|$)/.exec(s);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) {
        return { title: s, time: '' };
    }
    const title = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim();
    return { title: title || s, time: `${m[1].padStart(2, '0')}:${m[2]}` };
}

const comma = (n, digits = 1) => n.toFixed(digits).replace('.', ',');

function fmtBytes(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1024 ** 4) {
        return `${comma(b / 1024 ** 4)} TB`;
    }
    if (b >= 1000 * 1024 ** 2) {
        const g = b / 1024 ** 3;
        return `${g >= 100 ? Math.round(g) : comma(g)} GB`;
    }
    if (b >= 1024 ** 2) {
        return `${Math.round(b / 1024 ** 2)} MB`;
    }
    return `${Math.round(b / 1024)} KB`;
}

// fraction 0..1 -> "2,2%" under 10 %, else "14%"
function fmtShare(f) {
    const p = Math.max(0, Number(f) || 0) * 100;
    return p < 9.95 ? `${comma(p)}%` : `${Math.round(p)}%`;
}

function countdown(sec) {
    const s = Math.max(0, Math.ceil(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const mm = String(m).padStart(h ? 2 : 1, '0');
    return h ? `${h}:${mm}:${String(r).padStart(2, '0')}` : `${mm}:${String(r).padStart(2, '0')}`;
}

function agoVi(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (s < 60) {
        return 'vừa xong';
    }
    if (s < 3600) {
        return `${Math.floor(s / 60)} phút`;
    }
    if (s < 86400) {
        return `${Math.floor(s / 3600)} giờ`;
    }
    return `${Math.floor(s / 86400)} ngày`;
}

function monthTitleVi(date) {
    return `Tháng ${date.getMonth() + 1} ${date.getFullYear()}`;
}

function isoDay(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Monday-first week containing `date` shifted by `offset` weeks.
function weekDays(date, offset = 0, today = new Date()) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset * 7);
    const dow = d.getDay();
    const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (dow === 0 ? -6 : 1 - dow));
    const t = isoDay(today);
    const out = [];
    for (let i = 0; i < 7; i++) {
        const c = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
        out.push({ label: WEEKDAY_VI[c.getDay()], day: c.getDate(), iso: isoDay(c), isToday: isoDay(c) === t, date: c });
    }
    return out;
}

function mediaTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

// Interpolated playback position while Playing.
function livePosition(player, seenAtUs, nowUs) {
    if (!player) {
        return 0;
    }
    let pos = Number(player.positionSec) || 0;
    if (player.status === 'Playing' && seenAtUs > 0 && nowUs > seenAtUs) {
        pos += (nowUs - seenAtUs) / 1e6;
    }
    const len = Number(player.lengthSec) || 0;
    return len > 0 ? Math.min(pos, len) : pos;
}

// Network history entry -> [rx, tx] (accepts [rx,tx], {rx,tx}, {down,up})
function netPair(e) {
    if (Array.isArray(e)) {
        return [Number(e[0]) || 0, Number(e[1]) || 0];
    }
    if (e && typeof e === 'object') {
        return [Number(e.rx ?? e.down) || 0, Number(e.tx ?? e.up) || 0];
    }
    return [Number(e) || 0, 0];
}

function padHistory(arr, n, fill = 0) {
    const a = Array.isArray(arr) ? arr.slice(-n) : [];
    while (a.length < n) {
        a.unshift(fill);
    }
    return a;
}

module.exports = {
    clampNum, panelRect, pointIn, inHoverZone, parseRecentXbel, uriBasename, decodeXml,
    parseTimerInput, parseAgendaInput, fmtBytes, comma, fmtShare, countdown, agoVi,
    monthTitleVi, isoDay, weekDays, mediaTime, livePosition, netPair, padHistory,
};
