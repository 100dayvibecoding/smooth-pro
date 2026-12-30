'use strict';

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function formatTime(seconds) {
    const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function parseCpu(statText) {
    if (typeof statText !== 'string' || !statText) {
        return null;
    }
    const line = statText.split('\n').find(l => /^cpu\s+/.test(l));
    if (!line) {
        return null;
    }
    const nums = line.trim().split(/\s+/).slice(1, 9).map(Number);
    if (nums.length < 4 || nums.some(n => !Number.isFinite(n) || n < 0)) {
        return null;
    }
    const idle = nums[3] + (nums[4] || 0);
    const total = nums.reduce((acc, n) => acc + n, 0);
    return { idle, total };
}

function cpuPercent(prev, cur) {
    if (!prev || !cur) {
        return 0;
    }
    const dTotal = cur.total - prev.total;
    const dIdle = cur.idle - prev.idle;
    if (!Number.isFinite(dTotal) || !Number.isFinite(dIdle) || dTotal <= 0) {
        return 0;
    }
    return clamp(Math.round(((dTotal - dIdle) / dTotal) * 100), 0, 100);
}

function parseMemValue(lines, key) {
    const prefix = `${key}:`;
    const line = lines.find(l => l.startsWith(prefix));
    if (!line) {
        return null;
    }
    const match = line.slice(prefix.length).trim().match(/^(\d+)/);
    return match ? Number(match[1]) : null;
}

function parseMemDetails(meminfoText) {
    if (typeof meminfoText !== 'string' || !meminfoText) {
        return { percent: 0, usedGb: 0, totalGb: 0 };
    }
    const lines = meminfoText.split('\n');
    const totalKb = parseMemValue(lines, 'MemTotal');
    if (!totalKb || totalKb <= 0) {
        return { percent: 0, usedGb: 0, totalGb: 0 };
    }
    let availKb = parseMemValue(lines, 'MemAvailable');
    if (availKb === null) {
        const free = parseMemValue(lines, 'MemFree') || 0;
        const buffers = parseMemValue(lines, 'Buffers') || 0;
        const cached = parseMemValue(lines, 'Cached') || 0;
        availKb = free + buffers + cached;
    }
    const usedKb = Math.max(0, totalKb - availKb);
    const kbPerGb = 1024 * 1024;
    return {
        percent: clamp(Math.round((usedKb / totalKb) * 100), 0, 100),
        usedGb: Number((usedKb / kbPerGb).toFixed(1)),
        totalGb: Number((totalKb / kbPerGb).toFixed(1)),
    };
}

function parseMem(meminfoText) {
    return parseMemDetails(meminfoText).percent;
}

function pushHistory(arr, value, maxLen = 18) {
    const next = Array.isArray(arr) ? arr.slice() : [];
    next.push(clamp(Number(value) || 0, 0, 100));
    while (next.length > maxLen) {
        next.shift();
    }
    return next;
}

function pickState({ timerRunning = false, hasPlayer = false } = {}) {
    if (timerRunning) {
        return 'timer';
    }
    if (hasPlayer) {
        return 'media';
    }
    return 'idle';
}

function pickPlayer(players) {
    if (!Array.isArray(players) || players.length === 0) {
        return null;
    }
    const playing = players.find(p => p && p.status === 'Playing');
    if (playing) {
        return playing;
    }
    return players.find(p => p && p.status === 'Paused') || null;
}

function formatGb(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return '0 GB';
    }
    const gb = bytes / (1024 * 1024 * 1024);
    return gb >= 100 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

function greetingVi(hour, username) {
    const name = username ? `, ${username}` : '';
    if (hour >= 5 && hour < 12) {
        return `Chào buổi sáng${name}`;
    }
    if (hour >= 12 && hour < 18) {
        return `Chào buổi chiều${name}`;
    }
    return `Chào buổi tối${name}`;
}

const WEEKDAYS_SHORT_VI = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const WEEKDAYS_FULL_VI = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

function formatClockVi(date) {
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

function formatShortDateVi(date) {
    const wd = WEEKDAYS_SHORT_VI[date.getDay()];
    const dd = String(date.getDate()).padStart(2, '0');
    const mo = String(date.getMonth() + 1).padStart(2, '0');
    return `${wd} ${dd}/${mo}`;
}

function formatFullDateVi(date) {
    const wd = WEEKDAYS_FULL_VI[date.getDay()];
    return `${wd}, ${date.getDate()} tháng ${date.getMonth() + 1}`;
}

function buildWeekDays(date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = d.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMon);
    const out = [];
    for (let i = 0; i < 7; i++) {
        const cur = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
        out.push({
            label: WEEKDAYS_SHORT_VI[cur.getDay()],
            day: cur.getDate(),
            isToday: cur.getTime() === d.getTime(),
        });
    }
    return out;
}

const SNAP_LAYOUTS = [
    {
        id: 'split-50-50',
        label: 'Chia đôi 50/50',
        zones: [
            { id: 'left-half', x: 0, y: 0, w: 0.5, h: 1 },
            { id: 'right-half', x: 0.5, y: 0, w: 0.5, h: 1 },
        ],
    },
    {
        id: 'split-66-34',
        label: 'Chính 66% / Phụ 34%',
        zones: [
            { id: 'left-wide', x: 0, y: 0, w: 0.66, h: 1 },
            { id: 'right-narrow', x: 0.66, y: 0, w: 0.34, h: 1 },
        ],
    },
    {
        id: 'thirds',
        label: '3 cột đều',
        zones: [
            { id: 'col-1', x: 0, y: 0, w: 1 / 3, h: 1 },
            { id: 'col-2', x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
            { id: 'col-3', x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
        ],
    },
    {
        id: 'left-plus-right-stack',
        label: 'Trái cao / 2 phải',
        zones: [
            { id: 'main-left', x: 0, y: 0, w: 0.5, h: 1 },
            { id: 'top-right', x: 0.5, y: 0, w: 0.5, h: 0.5 },
            { id: 'bot-right', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
        ],
    },
    {
        id: 'quarters',
        label: '4 góc bằng nhau',
        zones: [
            { id: 'tl', x: 0, y: 0, w: 0.5, h: 0.5 },
            { id: 'tr', x: 0.5, y: 0, w: 0.5, h: 0.5 },
            { id: 'bl', x: 0, y: 0.5, w: 0.5, h: 0.5 },
            { id: 'br', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
        ],
    },
    {
        id: 'center-focus',
        label: 'Giữa rộng (Ultrawide)',
        zones: [
            { id: 'side-l', x: 0, y: 0, w: 0.25, h: 1 },
            { id: 'center', x: 0.25, y: 0, w: 0.5, h: 1 },
            { id: 'side-r', x: 0.75, y: 0, w: 0.25, h: 1 },
        ],
    },
];

function computeSnapRect(workArea, zone, gap = 6) {
    const g = Math.max(0, Number(gap) || 0);
    const x1 = Math.round(workArea.x + workArea.width * zone.x + (zone.x === 0 ? g : g / 2));
    const y1 = Math.round(workArea.y + workArea.height * zone.y + (zone.y === 0 ? g : g / 2));
    const rightEdge = zone.x + zone.w >= 0.999 ? g : g / 2;
    const botEdge = zone.y + zone.h >= 0.999 ? g : g / 2;
    const x2 = Math.round(workArea.x + workArea.width * (zone.x + zone.w) - rightEdge);
    const y2 = Math.round(workArea.y + workArea.height * (zone.y + zone.h) - botEdge);
    return {
        x: x1,
        y: y1,
        w: Math.max(120, x2 - x1),
        h: Math.max(120, y2 - y1),
    };
}

function getMaximizeHitbox(frameRect, buttonLayout = ':minimize,maximize,close') {
    if (!frameRect || frameRect.width < 160 || frameRect.height < 100) {
        return null;
    }
    const parts = String(buttonLayout || ':minimize,maximize,close').split(':');
    const leftButtons = (parts[0] || '').split(',').filter(Boolean);
    const rightButtons = (parts[1] || '').split(',').filter(Boolean);
    const btnW = 38;
    const topBand = 46;

    const rightIdx = rightButtons.indexOf('maximize');
    if (rightIdx !== -1) {
        const fromRight = rightButtons.length - 1 - rightIdx;
        const x2 = frameRect.x + frameRect.width - fromRight * btnW - 4;
        const x1 = x2 - btnW - 8;
        return { x1, y1: frameRect.y - 2, x2, y2: frameRect.y + topBand };
    }
    const leftIdx = leftButtons.indexOf('maximize');
    if (leftIdx !== -1) {
        const x1 = frameRect.x + leftIdx * btnW + 2;
        const x2 = x1 + btnW + 6;
        return { x1, y1: frameRect.y - 2, x2, y2: frameRect.y + topBand };
    }
    return null;
}

function pointInRect(px, py, rect) {
    if (!rect) {
        return false;
    }
    return px >= rect.x1 && px <= rect.x2 && py >= rect.y1 && py <= rect.y2;
}

function isInMaximizeHitbox(frameRect, cursor, buttonLayout) {
    const box = getMaximizeHitbox(frameRect, buttonLayout);
    return pointInRect(cursor.x, cursor.y, box);
}

function filterApps(apps, query) {
    if (!Array.isArray(apps)) {
        return [];
    }
    const q = String(query || '').trim().toLowerCase();
    if (!q) {
        return apps;
    }
    return apps.filter(app => {
        const name = (app.name || '').toLowerCase();
        const id = (app.id || '').toLowerCase();
        const desc = (app.description || '').toLowerCase();
        return name.includes(q) || id.includes(q) || desc.includes(q);
    });
}

// ---------------------------------------------------------------------------
// v2 helpers (pure, node-testable)
// ---------------------------------------------------------------------------

// Totals of /proc/net/dev, loopback and virtual bridges excluded.
function parseNetDev(text) {
    const out = { rx: 0, tx: 0, ifaces: [] };
    if (typeof text !== 'string' || !text) {
        return out;
    }
    for (const raw of text.split('\n')) {
        const idx = raw.indexOf(':');
        if (idx < 0) {
            continue;
        }
        const name = raw.slice(0, idx).trim();
        if (!name || name === 'lo' || /^(docker|veth|br-|virbr|vnet|tun|tap)/.test(name)) {
            continue;
        }
        const nums = raw.slice(idx + 1).trim().split(/\s+/).map(Number);
        if (nums.length < 9 || !Number.isFinite(nums[0]) || !Number.isFinite(nums[8])) {
            continue;
        }
        out.rx += nums[0];
        out.tx += nums[8];
        out.ifaces.push({ name, rx: nums[0], tx: nums[8] });
    }
    return out;
}

// Bytes/second between two parseNetDev() samples taken dtSec apart.
function netRate(prev, cur, dtSec) {
    if (!prev || !cur || !(dtSec > 0)) {
        return { rx: 0, tx: 0 };
    }
    return {
        rx: Math.max(0, (cur.rx - prev.rx) / dtSec),
        tx: Math.max(0, (cur.tx - prev.tx) / dtSec),
    };
}

// Interface carrying the most traffic since boot (the one worth naming).
function busiestIface(parsed) {
    if (!parsed || !Array.isArray(parsed.ifaces) || parsed.ifaces.length === 0) {
        return '';
    }
    let best = parsed.ifaces[0];
    for (const i of parsed.ifaces) {
        if (i.rx + i.tx > best.rx + best.tx) {
            best = i;
        }
    }
    return best.name;
}

// Like pushHistory but without the 0..100 clamp (byte rates, objects).
function pushSample(arr, value, maxLen) {
    const next = Array.isArray(arr) ? arr.slice() : [];
    next.push(value);
    while (next.length > maxLen) {
        next.shift();
    }
    return next;
}

// `0 KB/s`, `10 KB/s`, `4,2 MB/s`, `1,1 GB/s`.
function formatRate(bytesPerSec) {
    const v = Number.isFinite(bytesPerSec) ? Math.max(0, bytesPerSec) : 0;
    const one = n => n.toFixed(1).replace('.', ',');
    if (v < 1024 * 1000) {
        return `${Math.round(v / 1024)} KB/s`;
    }
    const mb = v / (1024 * 1024);
    if (mb < 1000) {
        return `${mb >= 99.95 ? Math.round(mb) : one(mb)} MB/s`;
    }
    return `${one(mb / 1024)} GB/s`;
}

// `T3 30` (weekday + day of month) for the status island.
function formatDayVi(date) {
    return `${WEEKDAYS_SHORT_VI[date.getDay()]} ${date.getDate()}`;
}

// Pill priority: toast > volume > timer > media > idle (spec §6).
function pickPillState({ toast = null, volumeFlash = false, timerRunning = false } = {}) {
    if (toast) {
        return 'toast';
    }
    if (volumeFlash) {
        return 'volume';
    }
    if (timerRunning) {
        return 'timer';
    }
    return 'idle';
}

// Short greeting for the idle pill (no name: the pill hugs its content).
function pillGreetingVi(hour) {
    if (hour >= 5 && hour < 12) {
        return 'Chào buổi sáng';
    }
    if (hour >= 12 && hour < 18) {
        return 'Chào buổi chiều';
    }
    if (hour >= 18 && hour < 23) {
        return 'Chào buổi tối';
    }
    return 'Chúc ngủ ngon';
}

// Lens magnification for one icon (spec §5): 1 + k·m·smoothstep(n).
function lensScale(iconCx, pointerX, { reach = 92, m = 0.4, k = 1 } = {}) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(iconCx) || reach <= 0) {
        return 1;
    }
    const n = Math.max(0, 1 - Math.abs(iconCx - pointerX) / reach);
    const s = n * n * (3 - 2 * n);
    return 1 + clamp(k, 0, 1) * m * s;
}

// Left edges of a centred row of islands.
function layoutRow(widths, { gap = 8, x = 0, width = 0 } = {}) {
    const ws = Array.isArray(widths) ? widths.map(w => Math.max(0, Number(w) || 0)) : [];
    const total = ws.reduce((a, w) => a + w, 0) + gap * Math.max(0, ws.length - 1);
    let cur = x + Math.round((width - total) / 2);
    const out = [];
    for (const w of ws) {
        out.push(cur);
        cur += w + gap;
    }
    return { xs: out, total };
}

// Do two rects {x,y,w,h} overlap (strictly)?
function rectsOverlap(a, b) {
    if (!a || !b) {
        return false;
    }
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// Auto-hide decision (pure). Returns 'shown' | 'hidden'.
//   autohide: setting; overlap: a window reaches the strip; summoned: pointer
//   touched the edge and has not left yet; panelOpen: something of the bar is open.
function autohideSide({ autohide = false, overlap = false, summoned = false, panelOpen = false } = {}) {
    if (!autohide || !overlap || summoned || panelOpen) {
        return 'shown';
    }
    return 'hidden';
}

// Has the pointer left a summoned bar? (80 px away from the strip and the row).
function pointerLeftBar(px, py, row, away = 80) {
    if (!row) {
        return true;
    }
    const dx = px < row.x ? row.x - px : (px > row.x + row.w ? px - (row.x + row.w) : 0);
    const dy = py < row.y ? row.y - py : (py > row.y + row.h ? py - (row.y + row.h) : 0);
    return Math.hypot(dx, dy) >= away;
}

// Deterministic pseudo-random wave heights (4..16) for tick `t`, bar `i`.
function waveHeight(t, i, { min = 4, max = 16 } = {}) {
    const x = Math.sin((t + 1) * 12.9898 + (i + 1) * 78.233) * 43758.5453;
    const f = x - Math.floor(x);
    // Middle bars swing a little further, like a real level meter.
    const bias = 1 - Math.abs(i - 2) * 0.12;
    return min + (max - min) * clamp(f * bias + 0.08, 0, 1);
}

// Compact one-line text: collapse whitespace, cut to max chars with an ellipsis.
function compactText(s, max = 64) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    const chars = Array.from(t);
    return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : t;
}

module.exports = {
    clamp,
    parseNetDev,
    netRate,
    busiestIface,
    pushSample,
    formatRate,
    formatDayVi,
    pickPillState,
    pillGreetingVi,
    lensScale,
    layoutRow,
    rectsOverlap,
    autohideSide,
    pointerLeftBar,
    waveHeight,
    compactText,
    formatTime,
    parseCpu,
    cpuPercent,
    parseMemDetails,
    parseMem,
    pushHistory,
    pickState,
    pickPlayer,
    formatGb,
    greetingVi,
    formatClockVi,
    formatShortDateVi,
    formatFullDateVi,
    buildWeekDays,
    SNAP_LAYOUTS,
    computeSnapRect,
    getMaximizeHitbox,
    isInMaximizeHitbox,
    filterApps,
};
