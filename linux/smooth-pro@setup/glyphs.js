'use strict';
// Line glyphs drawn with Cairo on a 24×24 grid, so the bar looks the same with any icon theme.

const Cairo = imports.cairo;
const TAU = Math.PI * 2;

function col(cr, c, mul = 1) {
    cr.setSourceRGBA(c.r, c.g, c.b, (c.a === undefined ? 1 : c.a) * mul);
}

function rr(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function poly(cr, pts, close = false) {
    pts.forEach(([x, y], i) => (i ? cr.lineTo(x, y) : cr.moveTo(x, y)));
    if (close) {
        cr.closePath();
    }
}

const G = {
    home(cr) {
        cr.moveTo(3.6, 11);
        cr.lineTo(10.7, 4.3);
        cr.curveTo(11.5, 3.6, 12.5, 3.6, 13.3, 4.3);
        cr.lineTo(20.4, 11);
        cr.lineTo(20.4, 18.6);
        cr.curveTo(20.4, 19.8, 19.6, 20.6, 18.4, 20.6);
        cr.lineTo(14.8, 20.6);
        cr.lineTo(14.8, 15.6);
        cr.curveTo(14.8, 13.8, 9.2, 13.8, 9.2, 15.6);
        cr.lineTo(9.2, 20.6);
        cr.lineTo(5.6, 20.6);
        cr.curveTo(4.4, 20.6, 3.6, 19.8, 3.6, 18.6);
        cr.closePath();
        cr.stroke();
    },
    chip(cr) {
        rr(cr, 4, 4, 16, 16, 3.5);
        cr.stroke();
    },
    memory(cr) {
        rr(cr, 2.5, 5.5, 19, 13, 2.6);
        cr.stroke();
        for (const x of [8, 12, 16]) {
            poly(cr, [[x, 9.5], [x, 14.5]]);
            cr.stroke();
        }
    },
    headphones(cr) {
        cr.arc(12, 12.5, 8.5, Math.PI, TAU);
        cr.stroke();
        rr(cr, 3.5, 12.5, 4.6, 8, 1.8);
        cr.stroke();
        rr(cr, 15.9, 12.5, 4.6, 8, 1.8);
        cr.stroke();
    },
    ethernet(cr) {
        poly(cr, [[14, 4.5], [4.5, 4.5], [4.5, 16], [19.5, 16], [19.5, 13]]);
        cr.stroke();
        poly(cr, [[12, 16], [12, 19.6]]);
        cr.stroke();
        poly(cr, [[8, 19.8], [15, 19.8]]);
        cr.stroke();
        rr(cr, 16.6, 2.6, 5, 7, 2);
        cr.stroke();
        poly(cr, [[19.1, 9.6], [19.1, 13]]);
        cr.stroke();
    },
    bell(cr) {
        cr.moveTo(5, 17);
        cr.curveTo(6.4, 15, 6.4, 13.5, 6.4, 10.5);
        cr.curveTo(6.4, 3, 17.6, 3, 17.6, 10.5);
        cr.curveTo(17.6, 13.5, 17.6, 15, 19, 17);
        cr.closePath();
        cr.stroke();
        cr.arc(12, 17.6, 2.8, 0.25, Math.PI - 0.25);
        cr.stroke();
    },
    chevron(cr) {
        poly(cr, [[6, 14.8], [12, 9], [18, 14.8]]);
        cr.stroke();
    },
    stopwatch(cr) {
        cr.arc(12, 13.4, 7.4, 0, TAU);
        cr.stroke();
        poly(cr, [[12, 9.4], [12, 13.4]]);
        cr.stroke();
        poly(cr, [[9.6, 3], [14.4, 3]]);
        cr.stroke();
        poly(cr, [[18, 6.2], [19.4, 7.6]]);
        cr.stroke();
    },
    target(cr) {
        for (const r of [8.6, 4.8]) {
            cr.arc(12, 12, r, 0, TAU);
            cr.stroke();
        }
        cr.arc(12, 12, 1.5, 0, TAU);
        cr.fill();
    },
    checklist(cr) {
        for (const y of [6, 12, 18]) {
            poly(cr, [[3, y], [4.8, y + 1.7], [8, y - 1.7]]);
            cr.stroke();
            poly(cr, [[11, y], [21, y]]);
            cr.stroke();
        }
    },
    accessibility(cr) {
        cr.arc(12, 4.6, 2, 0, TAU);
        cr.stroke();
        poly(cr, [[4.5, 8.4], [9.6, 10.2], [14.4, 10.2], [19.5, 8.4]]);
        cr.stroke();
        poly(cr, [[9.6, 10.2], [9.6, 14], [7.4, 20.6]]);
        cr.stroke();
        poly(cr, [[14.4, 10.2], [14.4, 14], [16.6, 20.6]]);
        cr.stroke();
        poly(cr, [[9.6, 14.6], [14.4, 14.6]]);
        cr.stroke();
    },
    more(cr) {
        for (const x of [5.5, 12, 18.5]) {
            cr.arc(x, 12, 1.6, 0, TAU);
            cr.fill();
        }
    },
    gear(cr) {
        const n = 8;
        for (let i = 0; i <= n * 12; i++) {
            const a = i / (n * 12) * TAU;
            const r = 8.3 + 1.15 * Math.max(-1, Math.min(1, 1.9 * Math.cos(n * a)));
            const p = [12 + r * Math.cos(a), 12 + r * Math.sin(a)];
            if (i) {
                cr.lineTo(p[0], p[1]);
            } else {
                cr.moveTo(p[0], p[1]);
            }
        }
        cr.closePath();
        cr.stroke();
        cr.arc(12, 12, 3.1, 0, TAU);
        cr.stroke();
    },
    brush(cr) {
        cr.moveTo(20.6, 3.4);
        cr.curveTo(17.5, 4.6, 12.2, 9.6, 9.8, 13.2);
        cr.lineTo(11.4, 14.8);
        cr.curveTo(15, 12.2, 19.6, 6.8, 20.6, 3.4);
        cr.closePath();
        cr.stroke();
        cr.moveTo(9.4, 13.8);
        cr.curveTo(6.4, 13.4, 5.6, 15.6, 5.2, 17.6);
        cr.curveTo(4.9, 19, 4.2, 19.8, 3.2, 20.4);
        cr.curveTo(6.8, 21, 11.2, 19.6, 10.8, 15.2);
        cr.stroke();
    },
    bluetooth(cr) {
        poly(cr, [[6.8, 7.8], [17, 16.4], [12, 20.8], [12, 3.2], [17, 7.6], [6.8, 16.2]]);
        cr.stroke();
    },
    back(cr) {
        poly(cr, [[20, 12], [4.5, 12]]);
        cr.stroke();
        poly(cr, [[11, 5.4], [4.4, 12], [11, 18.6]]);
        cr.stroke();
    },
    down(cr) {
        poly(cr, [[5.6, 9], [12, 15.4], [18.4, 9]]);
        cr.stroke();
    },
    grid(cr) {
        for (const [x, y] of [[3.8, 3.8], [13.4, 3.8], [3.8, 13.4], [13.4, 13.4]]) {
            rr(cr, x, y, 6.8, 6.8, 1.8);
            cr.stroke();
        }
    },
    // ---- transport keys, filled
    pause(cr) {
        rr(cr, 5.6, 4.5, 4.2, 15, 1.3);
        cr.fill();
        rr(cr, 14.2, 4.5, 4.2, 15, 1.3);
        cr.fill();
    },
    play(cr) {
        poly(cr, [[8, 5.6], [8, 18.4], [18.4, 12]], true);
        cr.fillPreserve();
        cr.setLineWidth(2);
        cr.stroke();
    },
    next(cr) {
        poly(cr, [[6, 6.4], [6, 17.6], [14.6, 12]], true);
        cr.fillPreserve();
        cr.stroke();
        cr.setLineWidth(2.3);
        poly(cr, [[18.6, 5.8], [18.6, 18.2]]);
        cr.stroke();
    },
    prev(cr) {
        cr.translate(24, 0);
        cr.scale(-1, 1);
        G.next(cr);
    },
    // ---- brand marks, filled
    claude(cr) {
        cr.setLineWidth(2.1);
        for (let i = 0; i < 12; i++) {
            const a = i * TAU / 12 + 0.12;
            const r = i % 2 ? 9.2 : 10.4;
            poly(cr, [[12 + 2.2 * Math.cos(a), 12 + 2.2 * Math.sin(a)], [12 + r * Math.cos(a), 12 + r * Math.sin(a)]]);
            cr.stroke();
        }
    },
    codex(cr) {
        cr.setLineWidth(1.6);
        for (let i = 0; i < 6; i++) {
            cr.save();
            cr.translate(12, 12);
            cr.rotate(i * TAU / 6);
            cr.moveTo(-1.2, -4.2);
            cr.lineTo(-1.2, -7);
            cr.curveTo(-1.2, -11, 5, -11, 5, -7);
            cr.lineTo(5, -1.6);
            cr.stroke();
            cr.restore();
        }
    },
    antigravity(cr) {
        const g = new Cairo.LinearGradient(4, 20, 20, 6);
        g.addColorStopRGBA(0, 0.20, 0.45, 0.95, 1);
        g.addColorStopRGBA(0.45, 0.22, 0.60, 0.95, 1);
        g.addColorStopRGBA(0.7, 0.35, 0.75, 0.45, 1);
        g.addColorStopRGBA(1, 0.95, 0.45, 0.25, 1);
        cr.setSource(g);
        cr.moveTo(3.4, 20);
        cr.curveTo(7.6, 19, 8.6, 4, 12, 4);
        cr.curveTo(15.4, 4, 16.4, 19, 20.6, 20);
        cr.curveTo(16.8, 20.6, 15.6, 13.4, 12, 13.4);
        cr.curveTo(8.4, 13.4, 7.2, 20.6, 3.4, 20);
        cr.closePath();
        cr.fill();
    },
};

// Fill the area w×h (physical px) with a glyph.
function paint(name, cr, w, h, color, stroke = 1.7) {
    const g = G[name];
    if (!g) {
        return;
    }
    const k = Math.min(w, h) / 24;
    cr.save();
    cr.translate((w - 24 * k) / 2, (h - 24 * k) / 2);
    cr.scale(k, k);
    col(cr, color);
    cr.setLineWidth(stroke * Math.max(1, 18 / Math.min(w, h)));
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    g(cr);
    cr.restore();
}

const BRANDS = {
    claude: { bg: { r: 0.851, g: 0.467, b: 0.341, a: 1 }, fg: { r: 1, g: 1, b: 1, a: 1 }, k: 0.74 },
    codex: { bg: { r: 0.04, g: 0.04, b: 0.05, a: 1 }, fg: { r: 0.92, g: 0.92, b: 0.94, a: 1 }, k: 0.8 },
    antigravity: { bg: { r: 1, g: 1, b: 1, a: 1 }, fg: { r: 0, g: 0, b: 0, a: 1 }, k: 0.74 },
};

// A round brand mark centred at cx, cy.
function brand(id, cr, cx, cy, size) {
    const b = BRANDS[id];
    if (!b) {
        return;
    }
    col(cr, b.bg);
    cr.arc(cx, cy, size / 2, 0, TAU);
    cr.fill();
    const s = size * b.k;
    cr.save();
    cr.translate(cx - s / 2, cy - s / 2);
    paint(id, cr, s, s, b.fg);
    cr.restore();
}

module.exports = { paint, brand, roundRect: rr, NAMES: Object.keys(G) };
