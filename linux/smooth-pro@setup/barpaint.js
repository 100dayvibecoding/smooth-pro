'use strict';
// Colour helpers and Cairo painters shared by the bar's files.

const Cairo = imports.cairo;
const Pal = require('./palette');

// ---- colour helpers (palette colours are opaque objects; css() is the contract) ----------
function cssOf(c, mul = 1) {
    let s = 'rgba(255,255,255,1)';
    try {
        s = Pal.css(c);
    } catch (_e) {
        // Keep the fallback.
    }
    if (mul === 1) {
        return s;
    }
    const v = rgbaOf(c, mul);
    return `rgba(${Math.round(v[0] * 255)},${Math.round(v[1] * 255)},${Math.round(v[2] * 255)},${v[3].toFixed(3)})`;
}

function rgbaOf(c, mul = 1) {
    let s = '';
    try {
        s = Pal.css(c);
    } catch (_e) {
        s = '';
    }
    let m = /rgba?\(([^)]+)\)/i.exec(s);
    if (m) {
        const p = m[1].split(',').map(x => parseFloat(x));
        const a = p.length > 3 && Number.isFinite(p[3]) ? p[3] : 1;
        return [p[0] / 255, p[1] / 255, p[2] / 255, Math.max(0, Math.min(1, a * mul))];
    }
    m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?/i.exec(s);
    if (m) {
        const a = m[4] ? parseInt(m[4], 16) / 255 : 1;
        return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255, a * mul];
    }
    return [1, 1, 1, mul];
}

function withAlpha(c, a) {
    return Object.assign({}, c, { a });
}

function mixC(a, b, t) {
    try {
        return Pal.mix(a, b, t);
    } catch (_e) {
        return a;
    }
}

// ---- cairo painters (logical coordinates; the caller scales by sf) ------------------------
function src(cr, v) {
    cr.setSourceRGBA(v[0], v[1], v[2], v[3]);
}

function roundRect(cr, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0);
    cr.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2);
    cr.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI);
    cr.arc(x + rr, y + rr, rr, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function paintRing(cr, cx, cy, r, lw, frac, col, track) {
    cr.setLineWidth(lw);
    src(cr, track);
    cr.arc(cx, cy, r, 0, Math.PI * 2);
    cr.stroke();
    const f = Math.max(0, Math.min(1, frac || 0));
    if (f > 0.004) {
        cr.setLineCap(Cairo.LineCap.ROUND);
        src(cr, col);
        const a0 = -Math.PI / 2;
        cr.arc(cx, cy, r, a0, a0 + Math.PI * 2 * f);
        cr.stroke();
    }
}

function paintNote(cr, cx, cy, s, col) {
    src(cr, col);
    cr.setLineWidth(Math.max(1.2, s * 0.11));
    cr.setLineCap(Cairo.LineCap.ROUND);
    const hx = cx - s * 0.16;
    const hy = cy + s * 0.24;
    cr.save();
    cr.translate(hx, hy);
    cr.scale(1.25, 1);
    cr.arc(0, 0, s * 0.15, 0, Math.PI * 2);
    cr.restore();
    cr.fill();
    cr.moveTo(hx + s * 0.18, hy);
    cr.lineTo(hx + s * 0.18, cy - s * 0.32);
    cr.lineTo(hx + s * 0.44, cy - s * 0.2);
    cr.stroke();
}

function paintAlarm(cr, cx, cy, s, col) {
    src(cr, col);
    cr.setLineWidth(Math.max(1, s * 0.12));
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.arc(cx, cy + s * 0.04, s * 0.36, 0, Math.PI * 2);
    cr.stroke();
    cr.moveTo(cx, cy + s * 0.04);
    cr.lineTo(cx, cy - s * 0.16);
    cr.moveTo(cx, cy + s * 0.04);
    cr.lineTo(cx + s * 0.14, cy + s * 0.12);
    cr.stroke();
}

function paintBell(cr, cx, cy, s, col) {
    src(cr, col);
    cr.setLineWidth(Math.max(1.2, s * 0.1));
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.moveTo(cx - s * 0.32, cy + s * 0.2);
    cr.curveTo(cx - s * 0.26, cy - s * 0.42, cx + s * 0.26, cy - s * 0.42, cx + s * 0.32, cy + s * 0.2);
    cr.closePath();
    cr.stroke();
    cr.arc(cx, cy + s * 0.32, s * 0.07, 0, Math.PI * 2);
    cr.fill();
}

function volumeIconName(volume, muted) {
    if (muted || volume <= 0.001) {
        return 'audio-volume-muted-symbolic';
    }
    if (volume < 0.34) {
        return 'audio-volume-low-symbolic';
    }
    if (volume < 0.67) {
        return 'audio-volume-medium-symbolic';
    }
    return 'audio-volume-high-symbolic';
}

function sameShape(a, b) {
    return a && b && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5
        && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;
}

module.exports = {
    cssOf, rgbaOf, withAlpha, mixC, src, roundRect, paintRing, paintNote, paintAlarm, paintBell,
    volumeIconName, sameShape,
};
