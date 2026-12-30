'use strict';
// node --test tests/v2.logic.test.cjs — pure helpers used by the v2 bar/controller.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const L = require(path.join(__dirname, '..', 'smooth-pro@setup', 'logic.js'));

const NETDEV = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9000      10    0    0    0     0          0         0     9000      10    0    0    0     0       0          0
  eth0: 1000000   800    0    0    0     0          0         0   200000     300    0    0    0     0       0          0
wlp3s0: 5000000  4000    0    0    0     0          0         0   700000     900    0    0    0     0       0          0
docker0: 777777    1    0    0    0     0          0         0   777777       1    0    0    0     0       0          0
`;

test('v1 exports are still there', () => {
    for (const k of ['clamp', 'formatTime', 'parseCpu', 'cpuPercent', 'parseMemDetails', 'pushHistory',
        'pickState', 'pickPlayer', 'formatGb', 'greetingVi', 'formatClockVi', 'formatShortDateVi',
        'formatFullDateVi', 'buildWeekDays', 'SNAP_LAYOUTS', 'computeSnapRect', 'getMaximizeHitbox',
        'isInMaximizeHitbox', 'filterApps']) {
        assert.ok(k in L, k);
    }
});

test('parseNetDev sums real interfaces, skips lo/docker', () => {
    const p = L.parseNetDev(NETDEV);
    assert.equal(p.rx, 6000000);
    assert.equal(p.tx, 900000);
    assert.deepEqual(p.ifaces.map(i => i.name), ['eth0', 'wlp3s0']);
    assert.equal(L.busiestIface(p), 'wlp3s0');
    assert.deepEqual(L.parseNetDev(''), { rx: 0, tx: 0, ifaces: [] });
    assert.equal(L.busiestIface(null), '');
});

test('netRate is per second and never negative', () => {
    assert.deepEqual(L.netRate({ rx: 0, tx: 0 }, { rx: 2048, tx: 1024 }, 2), { rx: 1024, tx: 512 });
    assert.deepEqual(L.netRate({ rx: 10, tx: 10 }, { rx: 0, tx: 0 }, 1), { rx: 0, tx: 0 });
    assert.deepEqual(L.netRate(null, { rx: 1, tx: 1 }, 1), { rx: 0, tx: 0 });
});

test('pushSample keeps the newest N', () => {
    let a = [];
    for (let i = 0; i < 45; i++) {
        a = L.pushSample(a, { rx: i, tx: i }, 40);
    }
    assert.equal(a.length, 40);
    assert.equal(a[0].rx, 5);
    assert.equal(a[39].rx, 44);
});

test('formatRate', () => {
    assert.equal(L.formatRate(0), '0 KB/s');
    assert.equal(L.formatRate(812), '1 KB/s');
    assert.equal(L.formatRate(10 * 1024), '10 KB/s');
    assert.equal(L.formatRate(13.4 * 1024), '13 KB/s');
    assert.equal(L.formatRate(4.2 * 1024 * 1024), '4,2 MB/s');
    assert.equal(L.formatRate(150 * 1024 * 1024), '150 MB/s');
    assert.equal(L.formatRate(NaN), '0 KB/s');
});

test('formatDayVi gives `T3 30`', () => {
    assert.equal(L.formatDayVi(new Date(2026, 11, 29)), 'T3 29');
    assert.equal(L.formatDayVi(new Date(2026, 11, 27)), 'CN 27');
});

test('pill priority toast > volume > timer > idle; music has an island of its own', () => {
    const player = { status: 'Playing' };
    assert.equal(L.pickPillState({}), 'idle');
    assert.equal(L.pickPillState({ player }), 'idle');
    assert.equal(L.pickPillState({ player: { status: 'Stopped' } }), 'idle');
    assert.equal(L.pickPillState({ player, timerRunning: true }), 'timer');
    assert.equal(L.pickPillState({ player, timerRunning: true, volumeFlash: true }), 'volume');
    assert.equal(L.pickPillState({ player, timerRunning: true, volumeFlash: true, toast: { id: 1 } }), 'toast');
});

test('greeting is short and Vietnamese', () => {
    assert.equal(L.pillGreetingVi(8), 'Chào buổi sáng');
    assert.equal(L.pillGreetingVi(14), 'Chào buổi chiều');
    assert.equal(L.pillGreetingVi(20), 'Chào buổi tối');
    assert.equal(L.pillGreetingVi(2), 'Chúc ngủ ngon');
});

test('lensScale: 1.4 under the pointer, 1 beyond reach, smooth', () => {
    assert.equal(L.lensScale(100, 100), 1.4);
    assert.equal(L.lensScale(100, 192), 1);
    assert.equal(L.lensScale(100, 300), 1);
    const mid = L.lensScale(100, 146);
    assert.ok(mid > 1.15 && mid < 1.25, String(mid));
    assert.equal(L.lensScale(100, 100, { k: 0 }), 1);
    assert.equal(L.lensScale(100, 100, { k: 0.5 }), 1.2);
});

test('layoutRow centres islands with gaps', () => {
    const { xs, total } = L.layoutRow([100, 200, 50], { gap: 8, x: 0, width: 1920 });
    assert.equal(total, 366);
    assert.equal(xs[0], 777);
    assert.equal(xs[1], 885);
    assert.equal(xs[2], 1093);
    const r = L.layoutRow([100], { gap: 8, x: 1920, width: 1000 });
    assert.equal(r.xs[0], 2370);
});

test('rectsOverlap', () => {
    const strip = { x: 0, y: 1018, w: 1920, h: 62 };
    assert.ok(L.rectsOverlap({ x: 0, y: 0, w: 1920, h: 1080 }, strip));
    assert.ok(!L.rectsOverlap({ x: 0, y: 0, w: 1920, h: 1018 }, strip));
    assert.ok(!L.rectsOverlap(null, strip));
});

test('autohideSide decision table', () => {
    assert.equal(L.autohideSide({ autohide: false, overlap: true }), 'shown');
    assert.equal(L.autohideSide({ autohide: true, overlap: false }), 'shown');
    assert.equal(L.autohideSide({ autohide: true, overlap: true }), 'hidden');
    assert.equal(L.autohideSide({ autohide: true, overlap: true, summoned: true }), 'shown');
    assert.equal(L.autohideSide({ autohide: true, overlap: true, panelOpen: true }), 'shown');
});

test('pointerLeftBar uses an 80 px margin around the row', () => {
    const row = { x: 500, y: 1000, w: 900, h: 46 };
    assert.equal(L.pointerLeftBar(700, 1020, row), false);
    assert.equal(L.pointerLeftBar(700, 950, row), false);
    assert.equal(L.pointerLeftBar(700, 919, row), true);
    assert.equal(L.pointerLeftBar(1500, 1020, row), true);
    assert.equal(L.pointerLeftBar(10, 10, null), true);
});

test('waveHeight stays within 4..16 and varies', () => {
    const seen = new Set();
    for (let t = 0; t < 50; t++) {
        for (let i = 0; i < 5; i++) {
            const h = L.waveHeight(t, i);
            assert.ok(h >= 4 && h <= 16, String(h));
            seen.add(Math.round(h));
        }
    }
    assert.ok(seen.size > 6);
});

test('compactText', () => {
    assert.equal(L.compactText('  a\n b  '), 'a b');
    assert.equal(L.compactText('x'.repeat(70), 64).length, 64);
    assert.ok(L.compactText('x'.repeat(70), 64).endsWith('…'));
});
