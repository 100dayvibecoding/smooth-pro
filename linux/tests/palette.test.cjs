'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../smooth-pro@setup/palette.js');
const { rgb, css, hsl, fromHsl, hex, contrast, readable, vivid, accentFromPixels, makePalette, mix } = P;

const img = (h, n) => {
    const out = [];
    for (let i = 0; i < n; i++)
        out.push((h >> 16) & 255, (h >> 8) & 255, h & 255, 255);
    return out;
};

test('rgb / css / hex', () => {
    assert.deepEqual(rgb('#ff8000'), { r: 1, g: 128 / 255, b: 0, a: 1 });
    assert.deepEqual(rgb(0xff8000), rgb('ff8000'));
    assert.equal(css(rgb(0x8b7bff)), 'rgba(139,123,255,1)');
    assert.equal(css(rgb(0x8b7bff), 0.35), 'rgba(139,123,255,0.35)');
    assert.equal(css({ r: 1, g: 1, b: 1, a: 0.065 }), 'rgba(255,255,255,0.065)');
    assert.equal(hex(rgb('#d76689')), '#d76689');
    assert.equal(hex(mix(rgb(0), rgb(0xffffff), 0.5)), '#808080');
});

test('hsl round trip (upstream test)', () => {
    for (const c of [0x336699, 0xffcc00, 0x10ff80, 0x7f7f7f, 0xd76689]) {
        const [h, s, l] = hsl(rgb(c));
        assert.equal(hex(fromHsl(h, s, l)), hex(rgb(c)));
    }
});

test('a dull colour becomes readable and keeps its hue (upstream test)', () => {
    const c = readable(rgb(0x7b797d));
    assert.ok(contrast(c, rgb(0x131318)) >= 5);
    assert.ok(hsl(c)[1] < 0.1, 'grey stays grey');
    assert.deepEqual(readable(rgb(0xffffff)), rgb(0xffffff));
});

test('accent follows the image (upstream test)', () => {
    const px = [...img(0x808080, 600), ...img(0xd05070, 300), ...img(0x3060c0, 100)];
    const [h] = hsl(accentFromPixels(Uint8Array.from(px)));
    assert.ok(!(h >= 20 && h <= 330), String(h));
    assert.equal(accentFromPixels(Uint8Array.from(img(0x404040, 100))), null);
    assert.equal(accentFromPixels(new Uint8Array(0)), null);
});

test('accent from synthetic wallpapers: blue bloom, green, transparent pixels ignored', () => {
    // dark navy background with a bright blue bloom
    const px = [];
    for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
            const d = Math.hypot(x - 32, y - 40) / 40;
            const k = Math.max(0, 1 - d);
            px.push(Math.round(10 + 30 * k), Math.round(20 + 90 * k), Math.round(60 + 190 * k), 255);
        }
    }
    const a = accentFromPixels(Uint8Array.from(px));
    const [h, s, l] = hsl(a);
    assert.ok(h > 200 && h < 240, `blue hue ${h}`);
    assert.ok(s >= 0.5 && l >= 0.55, `vivid ${s} ${l}`);
    assert.ok(contrast(a, rgb(0x131318)) >= 5);
    const g = accentFromPixels(Uint8Array.from(img(0x1d8a5a, 50)));
    assert.ok(Math.abs(hsl(g)[0] - hsl(rgb(0x1d8a5a))[0]) < 6);
    // transparent red pixels don't count
    const t = Uint8Array.from([...img(0x1d8a5a, 10), ...img(0xff0000, 500).map((v, i) => (i % 4 === 3 ? 100 : v))]);
    assert.ok(Math.abs(hsl(accentFromPixels(t))[0] - hsl(rgb(0x1d8a5a))[0]) < 6);
    // a few coloured pixels in a grey sea are noise
    assert.equal(accentFromPixels(Uint8Array.from([...img(0x777777, 5000), ...img(0xff0000, 1)])), null);
});

test('text is readable on every accent, light and dark (upstream test)', () => {
    for (let h = 0; h < 360; h += 15) {
        for (const dark of [true, false]) {
            const p = makePalette(dark, vivid(fromHsl(h, 0.9, 0.4)), 0.7);
            assert.ok(contrast(p.text, p.solid) > 7, `hue ${h} dark ${dark}`);
            assert.ok(contrast(p.onAccent, p.accent) > 3, `hue ${h} dark ${dark}: ${contrast(p.onAccent, p.accent)}`);
            if (!dark)
                assert.ok(contrast(p.accent, rgb(0xffffff)) >= 4.5);
        }
    }
});

test('palette values are the upstream numbers', () => {
    const acc = rgb(0x5b8cff);
    const [h] = hsl(acc);
    const d = makePalette(true, acc);
    assert.equal(d.dark, true);
    assert.equal(hex(d.text), '#f6f6f8');
    assert.equal(d.dim.a, 0.66);
    assert.equal(d.faint.a, 0.42);
    assert.equal(d.rim.a, 0.16);
    assert.equal(d.tintTop.a, 0.72);
    assert.ok(Math.abs(d.tintBottom.a - 0.80) < 1e-9);
    assert.equal(hex(d.tintTop), hex(fromHsl(h, 0.16, 0.075)));
    assert.equal(hex(d.tintBottom), hex(fromHsl(h, 0.20, 0.055)));
    assert.equal(hex(d.solid), hex(fromHsl(h, 0.10, 0.09)));
    for (const k of ['text', 'dim', 'faint', 'card', 'track', 'well', 'raised', 'glow', 'line', 'accent', 'onAccent',
        'tintTop', 'tintBottom', 'solid', 'rim', 'good', 'warn', 'bad'])
        assert.match(css(d[k]), /^rgba\(\d+,\d+,\d+,[\d.]+\)$/, k);
    const l = makePalette(false, acc, 0.72);
    const s = 1 - (1 - 0.72) * 0.62;
    assert.ok(Math.abs(l.tintTop.a - s) < 1e-9);
    assert.ok(Math.abs(l.tintBottom.a - Math.min(s + 0.06, 0.97)) < 1e-9);
    assert.equal(hex(l.text), '#16161a');
    assert.equal(l.rim.a, 0.7);
    assert.equal(hex(l.onAccent), '#ffffff');
    // strength is clamped like upstream
    assert.equal(makePalette(true, acc, 2).tintTop.a, 0.95);
    assert.equal(makePalette(true, acc, 0).tintTop.a, 0.3);
    // default accent
    assert.equal(hex(makePalette(true, null).accent), '#8b7bff');
});
