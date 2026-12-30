'use strict';
// Springs that can be interrupted at any moment without a jump, the motion tokens the shell is
// built from, and one shared frame clock that drives them. Numbers follow upstream smooth-pro
// `motion` (MIT/Apache); code is our own.
//
// The pure part (Spring, Motion, cubicBezier) runs in node. The driver (springTo & co.) uses
// Clutter/GLib lazily; in node it can be ticked by hand through `_engine` for tests.

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

// A mass-1 spring. `omega` is the undamped angular frequency in rad/s, `zeta` the damping ratio.
class Spring {
    constructor(omega, zeta) {
        this.omega = omega;
        this.zeta = zeta;
    }

    // What Windows calls the period of a spring: 1/omega seconds.
    period() {
        return 1 / this.omega;
    }

    // [position, velocity] `t` seconds after starting at `x0` with velocity `v0`.
    sample(x0, v0, target, t) {
        const w = this.omega, z = this.zeta, d = x0 - target;
        if (t <= 0)
            return [x0, v0];
        if (Math.abs(z - 1) < 1e-3) {
            const c = v0 + w * d;
            const e = Math.exp(-w * t);
            return [target + (d + c * t) * e, (c - w * (d + c * t)) * e];
        }
        if (z < 1) {
            const wd = w * Math.sqrt(1 - z * z);
            const e = Math.exp(-z * w * t);
            const b = (v0 + z * w * d) / wd;
            const s = Math.sin(wd * t), c = Math.cos(wd * t);
            const x = e * (d * c + b * s);
            const v = -z * w * x + e * wd * (b * c - d * s);
            return [target + x, v];
        }
        const q = w * Math.sqrt(z * z - 1);
        const r1 = -z * w + q, r2 = -z * w - q;
        const c2 = (v0 - r1 * d) / (r2 - r1);
        const c1 = d - c2;
        const e1 = Math.exp(r1 * t), e2 = Math.exp(r2 * t);
        return [target + c1 * e1 + c2 * e2, c1 * r1 * e1 + c2 * r2 * e2];
    }

    // Seconds until the envelope is within `eps` of the travelled distance.
    settle(eps = 0.0005) {
        const z = this.zeta, w = this.omega;
        const decay = z <= 1 ? z * w : w * (z - Math.sqrt(z * z - 1));
        return -Math.log(eps) / decay;
    }

    overshoot() {
        if (this.zeta >= 1)
            return 0;
        return Math.exp(-this.zeta * Math.PI / Math.sqrt(1 - this.zeta * this.zeta));
    }
}

// Every duration and spring of the shell comes from here. Springs are always Spring objects;
// `reduced` makes the driver jump instead, and the durations become 0.
const Motion = {
    reduced: false,
    // The pill growing into a panel, an island opening, the pill changing width.
    panel: new Spring(15, 0.78),
    // Shrinking back never overshoots: a bounce on the way out reads as a glitch.
    retreat: new Spring(19, 1),
    // Magnification, selection, things finding their place.
    follow: new Spring(22, 0.82),
    // Islands going back over the screen edge.
    sink: new Spring(24, 1),
    // Something small that was let go, or has just appeared.
    bounce: new Spring(25, 0.42),
    // Hover and press feedback.
    feedback: new Spring(32, 1),
    // What hangs on the pointer swings back.
    swing: new Spring(13, 0.5),
    // Coming over the screen edge; `near` is 1 at the pointer, 0 far from it.
    emerge(near) {
        near = clamp(near, 0, 1);
        return new Spring(23 + 4 * near, 0.78 - 0.24 * near);
    },
    get contentIn() { return this.reduced ? 0 : 150; },
    get contentOut() { return this.reduced ? 0 : 80; },
    get popover() { return this.reduced ? 0 : 140; },
    get hop() { return this.reduced ? 0 : 520; },
    get bloom() { return this.reduced ? 0 : 420; },
    // ms after which the wave that starts at the pointer reaches `far` px away.
    wave(far) {
        return this.reduced ? 0 : clamp(far / 8, 0, 120);
    },
};

// CSS cubic-bezier(x1, y1, x2, y2) as a function of progress t (0..1) -> eased value.
function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = t => ((ax * t + bx) * t + cx) * t;
    const sy = t => ((ay * t + by) * t + cy) * t;
    const dx = t => (3 * ax * t + 2 * bx) * t + cx;
    return function (x) {
        if (x <= 0)
            return 0;
        if (x >= 1)
            return 1;
        let t = x;
        for (let i = 0; i < 8; i++) {
            const e = sx(t) - x;
            if (Math.abs(e) < 1e-6)
                return sy(t);
            const d = dx(t);
            if (Math.abs(d) < 1e-6)
                break;
            t -= e / d;
        }
        let lo = 0, hi = 1;
        t = x;
        for (let i = 0; i < 40; i++) {
            const v = sx(t);
            if (Math.abs(v - x) < 1e-6)
                break;
            if (v < x)
                lo = t;
            else
                hi = t;
            t = (lo + hi) / 2;
        }
        return sy(t);
    };
}

const Ease = {
    linear: t => t,
    outQuad: t => 1 - (1 - t) * (1 - t),
    outCubic: t => 1 - Math.pow(1 - t, 3),
    // Upstream "quick start, long soft landing".
    soft: cubicBezier(0.16, 1, 0.3, 1),
};

// ───────────────────────────── driver ─────────────────────────────
// One entry per (object, property). An entry has the running animation (`cur`) and maybe one
// waiting for its delay (`pend`); while it waits, the current one keeps running, and the new one
// starts from that position and velocity.

const _objs = new Map(); // obj -> { props: Map(prop -> entry), destroyId }
let _timeline = null;
let _frameId = 0;
let _clock = null; // injectable for tests: () => seconds
let _ticking = false;

function _hasGi() {
    return typeof imports !== 'undefined' && imports.gi;
}

function _now() {
    if (_clock)
        return _clock();
    if (_hasGi())
        return imports.gi.GLib.get_monotonic_time() / 1e6;
    return Date.now() / 1000;
}

function _isActor(obj) {
    if (!_hasGi())
        return false;
    try {
        return obj instanceof imports.gi.Clutter.Actor;
    } catch (e) {
        return false;
    }
}

function _write(obj, prop, v) {
    if (prop === 'opacity')
        v = Math.round(clamp(v, 0, 255));
    try {
        obj[prop] = v;
    } catch (e) {
        // A disposed object: forget about it.
        cancel(obj);
        return false;
    }
    return true;
}

function _entry(obj, prop, create) {
    let rec = _objs.get(obj);
    if (!rec) {
        if (!create)
            return null;
        rec = { props: new Map(), destroyId: 0 };
        _objs.set(obj, rec);
        if (_isActor(obj)) {
            try {
                rec.destroyId = obj.connect('destroy', () => cancel(obj));
            } catch (e) {
                rec.destroyId = 0;
            }
        }
    }
    let e = rec.props.get(prop);
    if (!e && create) {
        e = { obj, prop, cur: null, pend: null };
        rec.props.set(prop, e);
    }
    return e || null;
}

function _dropObj(obj) {
    const rec = _objs.get(obj);
    if (!rec)
        return;
    _objs.delete(obj);
    if (rec.destroyId) {
        try {
            obj.disconnect(rec.destroyId);
        } catch (e) {
            // already gone
        }
    }
}

function _dropEntry(e) {
    const rec = _objs.get(e.obj);
    if (!rec)
        return;
    if (rec.props.get(e.prop) === e)
        rec.props.delete(e.prop);
    if (rec.props.size === 0)
        _dropObj(e.obj);
}

// Value of an animation at time t: [x, v, done].
function _eval(a, t) {
    if (a.kind === 'hold')
        return [a.value, 0, false];
    if (a.kind === 'spring') {
        const dt = t - a.start;
        if (dt <= 0)
            return [a.x0, a.v0, false];
        if (dt > a.settleT)
            return [a.target, 0, true];
        const [x, v] = a.spring.sample(a.x0, a.v0, a.target, dt);
        return [x, v, false];
    }
    if (a.kind === 'tween') {
        const dt = t - a.start;
        if (dt <= 0)
            return [a.from, 0, false];
        if (dt >= a.dur)
            return [a.to, 0, true];
        const p = dt / a.dur, h = 1e-3;
        const y = a.ease(p);
        const y2 = a.ease(Math.min(1, p + h));
        return [a.from + (a.to - a.from) * y, (a.to - a.from) * (y2 - y) / (h * a.dur), false];
    }
    if (a.kind === 'keys') {
        const dt = t - a.start;
        if (dt <= 0)
            return [a.from, 0, false];
        if (dt >= a.dur)
            return [a.frames[a.frames.length - 1][1], 0, true];
        const p = dt / a.dur;
        let pt = 0, pv = a.from;
        for (const [ft, fv, fe] of a.frames) {
            if (p <= ft) {
                const span = ft - pt;
                const k = span <= 0 ? 1 : (p - pt) / span;
                const ease = fe || Ease.linear;
                return [pv + (fv - pv) * ease(k), 0, false];
            }
            pt = ft;
            pv = fv;
        }
        return [pv, 0, false];
    }
    return [0, 0, true];
}

function _current(e, t) {
    if (e.cur) {
        const [x, v] = _eval(e.cur, t);
        return [x, v];
    }
    let x = Number(e.obj[e.prop]);
    if (!Number.isFinite(x))
        x = 0;
    return [x, 0];
}

function _ensureClock() {
    if (_timeline || _ticking || !_hasGi() || _clock)
        return;
    const Clutter = imports.gi.Clutter;
    _timeline = new Clutter.Timeline({ duration: 1000 });
    _timeline.set_repeat_count(-1);
    _frameId = _timeline.connect('new-frame', () => _tick(_now()));
    _timeline.start();
}

function _stopClock() {
    if (!_timeline)
        return;
    const tl = _timeline;
    _timeline = null;
    try {
        tl.disconnect(_frameId);
        tl.stop();
    } catch (e) {
        // ignore
    }
    _frameId = 0;
}

function _active() {
    for (const rec of _objs.values()) {
        for (const e of rec.props.values()) {
            if (e.cur || e.pend)
                return true;
        }
    }
    return false;
}

function _tick(now) {
    _ticking = true;
    const updates = [];
    const groups = new Set();
    const done = [];
    try {
        const entries = [];
        for (const rec of _objs.values())
            for (const e of rec.props.values())
                entries.push(e);
        for (const e of entries) {
            if (e.pend && now >= e.pend.at) {
                const p = e.pend;
                e.pend = null;
                p.begin(p.at);
            }
            const a = e.cur;
            if (a) {
                const [x, , fin] = _eval(a, now);
                if (a.kind !== 'hold' && !_write(e.obj, e.prop, x))
                    continue;
                if (a.group)
                    groups.add(a.group);
                else if (a.onUpdate && a.kind !== 'hold')
                    updates.push([a.onUpdate, x]);
                if (fin) {
                    e.cur = null;
                    if (a.group) {
                        a.group.left.delete(a);
                        if (a.group.left.size === 0 && a.group.onDone)
                            done.push(a.group.onDone);
                    } else if (a.onDone) {
                        done.push(a.onDone);
                    }
                }
            }
            if (!e.cur && !e.pend)
                _dropEntry(e);
        }
    } finally {
        _ticking = false;
    }
    for (const [fn, x] of updates)
        _safe(fn, x);
    for (const g of groups)
        if (g.onUpdate)
            _safe(g.onUpdate, g.obj);
    for (const fn of done)
        _safe(fn);
    if (!_active())
        _stopClock();
    else
        _ensureClock();
}

function _safe(fn, arg) {
    try {
        fn(arg);
    } catch (e) {
        if (typeof global !== 'undefined' && global.logError)
            global.logError('smooth-pro motion: ' + e + '\n' + (e.stack || ''));
        else if (typeof console !== 'undefined')
            console.error(e);
    }
}

// Replace the running animation of an entry; the one replaced is interrupted (no onDone).
function _replace(e, a) {
    const old = e.cur;
    if (old && old.group && old !== a)
        old.group.left.delete(old);
    e.cur = a;
}

function _schedule(e, delayMs, from, begin) {
    const now = _now();
    e.pend = null;
    if (from !== undefined && from !== null) {
        _replace(e, { kind: 'hold', value: from });
        _write(e.obj, e.prop, from);
    }
    if (delayMs > 0)
        e.pend = { at: now + delayMs / 1000, begin };
    else
        begin(now);
    _ensureClock();
}

function _makeSpring(e, target, spring, opts, group) {
    return t => {
        const [x, v] = _current(e, t);
        if (Math.abs(x - target) < 1e-4 && Math.abs(v) < 1e-3) {
            const a = { kind: 'spring', spring, x0: target, v0: 0, target, start: t, settleT: 0, group,
                onUpdate: group ? null : opts.onUpdate, onDone: group ? null : opts.onDone };
            if (group)
                group.left.add(a);
            _replace(e, a);
            return;
        }
        const a = {
            kind: 'spring', spring, x0: x, v0: v, target, start: t, settleT: spring.settle(0.0005), group,
            onUpdate: group ? null : opts.onUpdate, onDone: group ? null : opts.onDone,
        };
        if (group)
            group.left.add(a);
        _replace(e, a);
    };
}

// Send obj[prop] to `target` on a spring, starting from where it is and how fast it moves.
// opts: {delay (ms), from, onUpdate(v), onDone()}. spring null or Motion.reduced: at once.
function springTo(obj, prop, target, spring, opts = {}) {
    const instant = !spring || Motion.reduced;
    if (instant && !(opts.delay > 0 && !Motion.reduced)) {
        cancel(obj, prop);
        _write(obj, prop, target);
        if (opts.onUpdate)
            _safe(opts.onUpdate, target);
        if (opts.onDone)
            _safe(opts.onDone);
        return;
    }
    const e = _entry(obj, prop, true);
    const begin = instant
        ? t => {
            _replace(e, { kind: 'tween', from: target, to: target, start: t, dur: 0, ease: Ease.linear,
                onUpdate: opts.onUpdate, onDone: opts.onDone });
        }
        : _makeSpring(e, target, spring, opts, null);
    _schedule(e, Motion.reduced ? 0 : opts.delay || 0, opts.from, begin);
}

// Several properties of one object on one spring. opts.onUpdate(obj) is called once per frame
// after all of them moved; opts.onDone() when all have arrived. opts.from may be an object.
function springProps(obj, props, spring, opts = {}) {
    const keys = Object.keys(props);
    const from = opts.from || {};
    if (!spring || Motion.reduced) {
        for (const k of keys) {
            cancel(obj, k);
            _write(obj, k, props[k]);
        }
        if (opts.onUpdate)
            _safe(opts.onUpdate, obj);
        if (opts.onDone)
            _safe(opts.onDone);
        return;
    }
    const group = { obj, onUpdate: opts.onUpdate || null, onDone: opts.onDone || null, left: new Set() };
    const now = _now();
    let moving = false;
    for (const k of keys) {
        const target = props[k];
        const e = _entry(obj, k, true);
        // Already heading there: keep the movement, just adopt it.
        if (e.cur && e.cur.kind === 'spring' && e.cur.target === target && !e.pend && from[k] === undefined && !(opts.delay > 0)) {
            const [, , fin] = _eval(e.cur, now);
            if (!fin) {
                if (e.cur.group && e.cur.group !== group)
                    e.cur.group.left.delete(e.cur);
                e.cur.group = group;
                e.cur.onUpdate = null;
                e.cur.onDone = null;
                group.left.add(e.cur);
                moving = true;
                continue;
            }
        }
        const [x] = _current(e, now);
        if (from[k] === undefined && !(opts.delay > 0) && !e.cur && Math.abs(x - target) < 1e-4) {
            _dropEntry(e);
            continue;
        }
        moving = true;
        _schedule(e, opts.delay || 0, from[k], _makeSpring(e, target, spring, {}, group));
    }
    if (!moving) {
        if (opts.onUpdate)
            _safe(opts.onUpdate, obj);
        if (opts.onDone)
            _safe(opts.onDone);
        return;
    }
    // A group whose members all settled at once (tiny moves) still reports.
    if (group.left.size === 0 && ![...keys].some(k => {
        const e = _entry(obj, k, false);
        return e && e.pend;
    })) {
        if (opts.onUpdate)
            _safe(opts.onUpdate, obj);
        if (opts.onDone)
            _safe(opts.onDone);
    }
}

// Timed fade with ease-out-quad. opts: {delay, from, onDone}.
function fadeTo(actor, opacity, ms, opts = {}) {
    if (Motion.reduced || !(ms > 0)) {
        if (opts.delay > 0 && !Motion.reduced) {
            ms = 0;
        } else {
            cancel(actor, 'opacity');
            _write(actor, 'opacity', opacity);
            if (opts.onDone)
                _safe(opts.onDone);
            return;
        }
    }
    const e = _entry(actor, 'opacity', true);
    const begin = t => {
        const [x] = _current(e, t);
        _replace(e, { kind: 'tween', from: x, to: opacity, start: t, dur: Math.max(ms, 1) / 1000,
            ease: opts.ease || Ease.outQuad, onUpdate: opts.onUpdate, onDone: opts.onDone });
    };
    _schedule(e, opts.delay || 0, opts.from, begin);
}

// frames: [[t (0..1), value, easing?], ...]; each segment eased by its destination frame's easing.
// A segment from the current value leads to the first frame. opts: {delay, onUpdate, onDone}.
function keyframes(obj, prop, frames, ms, opts = {}) {
    if (Motion.reduced || !(ms > 0) || !frames.length) {
        cancel(obj, prop);
        if (frames.length)
            _write(obj, prop, frames[frames.length - 1][1]);
        if (opts.onDone)
            _safe(opts.onDone);
        return;
    }
    const e = _entry(obj, prop, true);
    const fr = frames.map(f => [f[0], f[1], f[2] || null]).sort((a, b) => a[0] - b[0]);
    const begin = t => {
        const [x] = _current(e, t);
        _replace(e, { kind: 'keys', from: x, frames: fr, start: t, dur: ms / 1000,
            onUpdate: opts.onUpdate, onDone: opts.onDone });
    };
    _schedule(e, opts.delay || 0, opts.from, begin);
}

// Stop animations of obj (one property, or all) where they are. No onDone.
function cancel(obj, prop) {
    const rec = _objs.get(obj);
    if (!rec)
        return;
    const list = prop === undefined || prop === null ? [...rec.props.values()] : [rec.props.get(prop)].filter(Boolean);
    for (const e of list) {
        if (e.cur && e.cur.group)
            e.cur.group.left.delete(e.cur);
        e.cur = null;
        e.pend = null;
        rec.props.delete(e.prop);
    }
    if (rec.props.size === 0)
        _dropObj(obj);
}

function isAnimating(obj, prop) {
    const rec = _objs.get(obj);
    if (!rec)
        return false;
    if (prop === undefined)
        return rec.props.size > 0;
    const e = rec.props.get(prop);
    return !!(e && (e.cur || e.pend));
}

// Target the property is heading to (or its value when idle).
function targetOf(obj, prop) {
    const e = _entry(obj, prop, false);
    if (e && e.cur && e.cur.kind === 'spring')
        return e.cur.target;
    if (e && e.cur && e.cur.kind === 'tween')
        return e.cur.to;
    return obj[prop];
}

// Other modules (effects) register cleanups here so one cancelAll() releases everything.
const _cancelHooks = new Set();
function addCancelHook(fn) {
    _cancelHooks.add(fn);
    return () => _cancelHooks.delete(fn);
}

function cancelAll() {
    for (const fn of [..._cancelHooks])
        _safe(fn);
    for (const obj of [...(_objs.keys())])
        cancel(obj);
    _objs.clear();
    _stopClock();
}

// Test hooks (node): drive the engine with a fake clock.
const _engine = {
    setClock(fn) { _clock = fn; },
    tick(now) { _tick(now === undefined ? _now() : now); },
    active: _active,
    get running() { return _timeline !== null; },
    get count() {
        let n = 0;
        for (const rec of _objs.values())
            n += rec.props.size;
        return n;
    },
};

module.exports = {
    Spring, Motion, cubicBezier, Ease,
    springTo, springProps, fadeTo, keyframes, cancel, cancelAll, isAnimating, targetOf, addCancelHook,
    _engine,
};
