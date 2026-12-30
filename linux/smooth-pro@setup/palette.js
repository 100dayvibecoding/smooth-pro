'use strict';
// Colours: the accent taken from the wallpaper and the palettes built from it.
// Numbers follow upstream smooth-pro `shapes/src/color.rs` (MIT/Apache); code is our own.
// Pure module: runs in node (tests) and in Cinnamon (CJS require).
//
// A colour is a plain object {r, g, b, a} with channels in 0..1. Use css() to style.

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function rgb(hex) {
    if (typeof hex === 'string') {
        let h = hex.trim().replace(/^#/, '');
        if (h.length === 3)
            h = h.split('').map(c => c + c).join('');
        hex = parseInt(h.slice(0, 6), 16);
        if (!Number.isFinite(hex))
            hex = 0;
    }
    return { r: ((hex >> 16) & 255) / 255, g: ((hex >> 8) & 255) / 255, b: (hex & 255) / 255, a: 1 };
}

const WHITE = Object.freeze(rgb(0xffffff));
const BLACK = Object.freeze(rgb(0x000000));

function alpha(c, a) {
    return { r: c.r, g: c.g, b: c.b, a };
}

function mix(a, b, t) {
    const m = (x, y) => x + (y - x) * t;
    return { r: m(a.r, b.r), g: m(a.g, b.g), b: m(a.b, b.b), a: m(a.a, b.a) };
}

function luminance(c) {
    const f = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function remEuclid(x, m) {
    const r = x % m;
    return r < 0 ? r + m : r;
}

function hsl(c) {
    const mx = Math.max(c.r, c.g, c.b), mn = Math.min(c.r, c.g, c.b);
    const l = (mx + mn) / 2, d = mx - mn;
    if (d < 1e-5)
        return [0, 0, l];
    const s = d / Math.max(1 - Math.abs(2 * l - 1), 1e-5);
    let h;
    if (mx === c.r)
        h = remEuclid((c.g - c.b) / d, 6);
    else if (mx === c.g)
        h = (c.b - c.r) / d + 2;
    else
        h = (c.r - c.g) / d + 4;
    return [h * 60, Math.min(s, 1), l];
}

function fromHsl(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = remEuclid(h, 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r, g, b;
    switch (Math.floor(hp)) {
    case 0: [r, g, b] = [c, x, 0]; break;
    case 1: [r, g, b] = [x, c, 0]; break;
    case 2: [r, g, b] = [0, c, x]; break;
    case 3: [r, g, b] = [0, x, c]; break;
    case 4: [r, g, b] = [x, 0, c]; break;
    default: [r, g, b] = [c, 0, x];
    }
    const m = l - c / 2;
    return { r: r + m, g: g + m, b: b + m, a: 1 };
}

function q255(v) {
    return Math.round(clamp(v, 0, 1) * 255);
}

function hex(c) {
    return '#' + [c.r, c.g, c.b].map(v => q255(v).toString(16).padStart(2, '0')).join('');
}

// 'rgba(r,g,b,a)' with 0–255 ints; alphaOverride replaces the colour's own alpha.
function css(c, alphaOverride) {
    const a = alphaOverride === undefined || alphaOverride === null ? c.a : alphaOverride;
    const ar = Math.round(clamp(a, 0, 1) * 1000) / 1000;
    return `rgba(${q255(c.r)},${q255(c.g)},${q255(c.b)},${ar})`;
}

// Same colour, only lighter where it would be lost on dark glass. A grey one stays grey.
function readable(c) {
    let out = c;
    const ground = rgb(0x131318);
    for (let i = 0; i < 8; i++) {
        if (contrast(out, ground) >= 5)
            break;
        out = mix(out, WHITE, 0.08);
    }
    return out;
}

// Same hue, in the range where it works as an accent on dark and light glass.
function vivid(c) {
    const [h, s, l] = hsl(c);
    return readable(fromHsl(h, clamp(s, 0.55, 0.85), clamp(l, 0.58, 0.68)));
}

const FALLBACK_ACCENT = Object.freeze(rgb(0x8b7bff));

// The hue covering the most of an image, weighted towards colours that read as colours.
// null for a grey (or empty) image. `rgba`: Uint8Array / array, 4 bytes per pixel.
function accentFromPixels(rgba) {
    if (!rgba || rgba.length < 4)
        return null;
    const w = new Float64Array(36);
    const sr = new Float64Array(36), sg = new Float64Array(36), sb = new Float64Array(36);
    let n = 0;
    const px = { r: 0, g: 0, b: 0, a: 1 };
    for (let o = 0; o + 3 < rgba.length; o += 4) {
        if (rgba[o + 3] <= 128)
            continue;
        px.r = rgba[o] / 255; px.g = rgba[o + 1] / 255; px.b = rgba[o + 2] / 255;
        const [h, s, l] = hsl(px);
        n += 1;
        const k = s * Math.pow(1 - Math.abs(2 * l - 1), 0.7);
        if (k < 0.06)
            continue;
        const i = Math.floor(h / 10) % 36;
        w[i] += k;
        sr[i] += px.r * k;
        sg[i] += px.g * k;
        sb[i] += px.b * k;
    }
    const smooth = i => w[i] + 0.6 * (w[(i + 1) % 36] + w[(i + 35) % 36]);
    let best = 0, bestV = -Infinity;
    for (let i = 0; i < 36; i++) {
        const v = smooth(i);
        if (v >= bestV) { // max_by keeps the last of equal maxima
            bestV = v;
            best = i;
        }
    }
    if (w[best] < n * 0.004 || w[best] === 0)
        return null;
    return vivid({ r: sr[best] / w[best], g: sg[best] / w[best], b: sb[best] / w[best], a: 1 });
}

function makePalette(dark, accent, strength = 0.72) {
    accent = accent ? { r: accent.r, g: accent.g, b: accent.b, a: accent.a === undefined ? 1 : accent.a } : FALLBACK_ACCENT;
    const [h] = hsl(accent);
    strength = clamp(strength, 0.3, 0.95);
    const ink = rgb(0x101014);
    const onAccent = contrast(accent, ink) >= contrast(accent, WHITE) ? ink : rgb(0xffffff);
    if (dark) {
        const base = fromHsl(h, 0.16, 0.075);
        const deep = fromHsl(h, 0.20, 0.055);
        return {
            dark: true,
            text: rgb(0xf6f6f8),
            dim: alpha(WHITE, 0.66),
            faint: alpha(WHITE, 0.42),
            card: alpha(WHITE, 0.065),
            track: alpha(WHITE, 0.12),
            well: alpha(WHITE, 0.065),
            raised: alpha(WHITE, 0.17),
            glow: alpha(WHITE, 0.065),
            line: alpha(WHITE, 0.09),
            accent,
            onAccent,
            tintTop: alpha(base, strength),
            tintBottom: alpha(deep, Math.min(strength + 0.08, 0.97)),
            solid: fromHsl(h, 0.10, 0.09),
            rim: alpha(WHITE, 0.16),
            highlight: alpha(WHITE, 0.10),
            good: rgb(0x4ade80),
            warn: rgb(0xfbbf24),
            bad: rgb(0xf87171),
        };
    }
    // White glass needs more body than black, or a dark wallpaper makes it look dirty.
    const s = 1 - (1 - strength) * 0.62;
    const base = fromHsl(h, 0.30, 0.97);
    let acc = accent;
    for (let i = 0; i < 64 && contrast(acc, WHITE) < 4.5; i++)
        acc = mix(acc, BLACK, 0.06);
    return {
        dark: false,
        text: rgb(0x16161a),
        dim: alpha(BLACK, 0.62),
        faint: alpha(BLACK, 0.44),
        card: alpha(WHITE, 0.46),
        track: alpha(BLACK, 0.08),
        well: alpha(BLACK, 0.055),
        raised: alpha(WHITE, 0.88),
        glow: alpha(BLACK, 0.045),
        line: alpha(BLACK, 0.08),
        accent: acc,
        onAccent: rgb(0xffffff),
        tintTop: alpha(base, s),
        tintBottom: alpha(mix(base, fromHsl(h, 0.35, 0.9), 0.6), Math.min(s + 0.06, 0.97)),
        solid: fromHsl(h, 0.16, 0.95),
        rim: alpha(WHITE, 0.7),
        highlight: alpha(WHITE, 0.6),
        good: rgb(0x16a34a),
        warn: rgb(0xb45309),
        bad: rgb(0xdc2626),
    };
}

module.exports = {
    rgb, css, mix, alpha, hsl, fromHsl, hex, luminance, contrast,
    accentFromPixels, vivid, readable, makePalette,
    WHITE, BLACK, FALLBACK_ACCENT,
};
