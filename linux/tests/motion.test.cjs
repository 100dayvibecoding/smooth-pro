'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../smooth-pro@setup/motion.js');
const { Spring, Motion, cubicBezier } = M;

test('spring arrives and overshoots as configured (upstream test)', () => {
    const s = new Spring(15, 0.7);
    let peak = 0;
    for (let i = 0; i < 2000; i++)
        peak = Math.max(peak, s.sample(0, 0, 1, i / 1000)[0]);
    assert.ok(Math.abs(peak - 1 - s.overshoot()) < 1e-3, `peak ${peak} overshoot ${s.overshoot()}`);
    assert.ok(Math.abs(s.sample(0, 0, 1, 3)[0] - 1) < 1e-4);
});

test('overshoot matches theory for every token', () => {
    for (const s of [Motion.panel, Motion.follow, Motion.bounce, Motion.emerge(0), Motion.emerge(1)]) {
        let peak = 0;
        for (let i = 0; i < 4000; i++)
            peak = Math.max(peak, s.sample(0, 0, 100, i / 2000)[0]);
        const want = 100 * (1 + s.overshoot());
        assert.ok(Math.abs(peak - want) < 0.05, `omega ${s.omega} zeta ${s.zeta}: ${peak} vs ${want}`);
    }
    for (const s of [Motion.retreat, Motion.sink, Motion.feedback, new Spring(12, 1.6)]) {
        assert.equal(s.overshoot(), 0);
        for (let i = 0; i < 4000; i++)
            assert.ok(s.sample(0, 0, 100, i / 2000)[0] <= 100 + 1e-9);
    }
});

test('velocity is the derivative (under, critical, over damped)', () => {
    for (const z of [0.5, 0.8, 1.0, 1.6]) {
        const s = new Spring(12, z);
        const h = 1e-4;
        for (const t of [0.05, 0.2, 0.5]) {
            const d = (s.sample(3, -4, 8, t + h)[0] - s.sample(3, -4, 8, t - h)[0]) / (2 * h);
            assert.ok(Math.abs(d - s.sample(3, -4, 8, t)[1]) < 0.01, `zeta ${z} t ${t}`);
        }
        assert.deepEqual(s.sample(3, -4, 8, 0), [3, -4]);
    }
});

test('settle: envelope below 0.0005 of travel after settle()', () => {
    for (const s of [Motion.panel, Motion.retreat, Motion.follow, Motion.bounce, Motion.feedback, new Spring(10, 2)]) {
        const T = s.settle();
        for (let t = T; t < T + 1; t += 0.01)
            // upstream bounds the exponential envelope; for zeta>=1 the polynomial factor leaves < 0.5 %
            assert.ok(Math.abs(s.sample(0, 0, 1, t)[0] - 1) < (s.zeta < 1 ? 0.0006 : 0.005), `omega ${s.omega} zeta ${s.zeta} t ${t}`);
    }
    // upstream numbers
    assert.ok(Math.abs(Motion.panel.settle() - (-Math.log(0.0005) / (0.78 * 15))) < 1e-12);
    assert.ok(Motion.panel.settle() > 0.6 && Motion.panel.settle() < 0.7);
});

test('tokens are the upstream numbers', () => {
    assert.deepEqual([Motion.panel.omega, Motion.panel.zeta], [15, 0.78]);
    assert.deepEqual([Motion.retreat.omega, Motion.retreat.zeta], [19, 1]);
    assert.deepEqual([Motion.follow.omega, Motion.follow.zeta], [22, 0.82]);
    assert.deepEqual([Motion.sink.omega, Motion.sink.zeta], [24, 1]);
    assert.deepEqual([Motion.bounce.omega, Motion.bounce.zeta], [25, 0.42]);
    assert.deepEqual([Motion.feedback.omega, Motion.feedback.zeta], [32, 1]);
    const e = Motion.emerge(1);
    assert.deepEqual([e.omega, +e.zeta.toFixed(6)], [27, 0.54]);
    assert.equal(Motion.contentIn, 150);
    assert.equal(Motion.contentOut, 80);
    assert.equal(Motion.popover, 140);
    assert.equal(Motion.hop, 520);
    assert.equal(Motion.bloom, 420);
});

test('the wave starts at the pointer (upstream test)', () => {
    assert.equal(Motion.wave(0), 0);
    assert.equal(Motion.wave(-5), 0);
    assert.ok(Motion.wave(100) < Motion.wave(300));
    assert.ok(Motion.wave(1e6) <= 120);
    assert.ok(Motion.emerge(1).overshoot() > Motion.emerge(0).overshoot());
});

test('reduced motion: durations zero, springTo jumps', () => {
    Motion.reduced = true;
    try {
        assert.equal(Motion.contentIn, 0);
        assert.equal(Motion.wave(500), 0);
        const o = { x: 0 };
        let done = false;
        M.springTo(o, 'x', 5, Motion.panel, { onDone: () => { done = true; } });
        assert.equal(o.x, 5);
        assert.ok(done);
    } finally {
        Motion.reduced = false;
    }
});

test('cubicBezier matches known points', () => {
    const lin = cubicBezier(0, 0, 1, 1);
    for (const t of [0, 0.1, 0.5, 0.9, 1])
        assert.ok(Math.abs(lin(t) - t) < 1e-5);
    const ease = cubicBezier(0.25, 0.1, 0.25, 1);
    assert.ok(Math.abs(ease(0.5) - 0.8024) < 2e-3, String(ease(0.5)));
    const rise = cubicBezier(0.2, 0.75, 0.45, 1);
    assert.ok(rise(0.3) > 0.6);
    const fall = cubicBezier(0.55, 0, 0.8, 0.25);
    assert.ok(fall(0.5) < 0.2);
    assert.equal(rise(0), 0);
    assert.equal(rise(1), 1);
});

// ── driver, ticked by hand ──
function clock() {
    let t = 1000;
    M._engine.setClock(() => t);
    return { set: v => { t = v; }, get: () => t, step: dt => { t += dt; M._engine.tick(t); } };
}

test('springTo: interrupt keeps position and velocity (upstream test)', () => {
    const c = clock();
    const o = { x: 0 };
    M.springTo(o, 'x', 100, new Spring(15, 0.75));
    for (let i = 0; i < 9; i++)
        c.step(0.01); // 90 ms
    const s = new Spring(15, 0.75);
    const [x, v] = s.sample(0, 0, 100, 0.09);
    assert.ok(Math.abs(o.x - x) < 1e-9);
    assert.ok(v > 0);
    M.springTo(o, 'x', 20, new Spring(19, 1));
    // value right after retarget, a hair later: continuous position and velocity
    c.step(1e-4);
    const expect = new Spring(19, 1).sample(x, v, 20, 1e-4)[0];
    assert.ok(Math.abs(o.x - expect) < 1e-6, `${o.x} vs ${expect}`);
    const slope = (o.x - x) / 1e-4;
    assert.ok(Math.abs(slope - v) < Math.abs(v) * 0.005, `slope ${slope} v ${v}`);
    for (let i = 0; i < 200; i++)
        c.step(0.01);
    assert.equal(o.x, 20);
    assert.equal(M._engine.count, 0, 'idle engine forgets everything');
    M._engine.setClock(null);
});

test('springProps: one onUpdate per frame, onDone once at the end; delay holds', () => {
    const c = clock();
    const o = { x: 0, y: 0, w: 10 };
    let updates = 0, done = 0;
    M.springProps(o, { x: 50, y: -20, w: 10 }, Motion.panel, { onUpdate: () => updates++, onDone: () => done++ });
    c.step(0.016);
    assert.equal(updates, 1);
    for (let i = 0; i < 100; i++)
        c.step(0.016);
    assert.equal(done, 1);
    assert.deepEqual(o, { x: 50, y: -20, w: 10 });
    // delayed, from
    M.springTo(o, 'x', 0, Motion.follow, { delay: 100, from: 80 });
    assert.equal(o.x, 80);
    c.step(0.05);
    assert.equal(o.x, 80);
    c.step(0.1);
    assert.ok(o.x < 80);
    for (let i = 0; i < 100; i++)
        c.step(0.016);
    assert.equal(o.x, 0);
    M._engine.setClock(null);
});

test('interrupted animations do not call onDone; cancel/cancelAll stop', () => {
    const c = clock();
    const o = { x: 0 };
    let first = 0, second = 0;
    M.springTo(o, 'x', 10, Motion.panel, { onDone: () => first++ });
    c.step(0.05);
    M.springTo(o, 'x', -10, Motion.retreat, { onDone: () => second++ });
    for (let i = 0; i < 100; i++)
        c.step(0.016);
    assert.equal(first, 0);
    assert.equal(second, 1);
    M.springTo(o, 'x', 10, Motion.panel);
    c.step(0.05);
    const held = o.x;
    M.cancel(o, 'x');
    c.step(0.05);
    assert.equal(o.x, held);
    M.springTo(o, 'x', 99, Motion.panel);
    M.fadeTo(o, 'opacity', 100);
    M.cancelAll();
    assert.equal(M._engine.count, 0);
    M._engine.setClock(null);
});

test('fadeTo and keyframes', () => {
    const c = clock();
    const a = { opacity: 0 };
    M.fadeTo(a, 255, 150);
    c.step(0.075);
    assert.ok(a.opacity > 127 && a.opacity < 255, String(a.opacity)); // ease-out: past half at half time
    c.step(0.1);
    assert.equal(a.opacity, 255);
    const o = { y: 0 };
    const rise = cubicBezier(0.2, 0.75, 0.45, 1), fall = cubicBezier(0.55, 0, 0.8, 0.25);
    const frames = [[0.08, 0, fall], [0.36, -10, rise], [0.64, 0, fall], [0.80, -1.6, rise], [1, 0, fall]];
    let min = 0;
    M.keyframes(o, 'y', frames, 520);
    for (let i = 0; i < 60; i++) {
        c.step(0.01);
        min = Math.min(min, o.y);
        if (Math.abs(c.get() - 1000 - 0.175 - 0.36 * 0.52) < 0.005)
            assert.ok(Math.abs(o.y + 10) < 0.5);
    }
    assert.ok(min <= -9.9 && min >= -10.0001, String(min));
    assert.equal(o.y, 0);
    M._engine.setClock(null);
});
