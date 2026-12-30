'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseClaude, parseCodex, parseAgy, mainLeft } = require('../smooth-pro@setup/ailimits.js');
const { readObjects } = require('../smooth-pro@setup/bluetooth.js');
const { describe: lang } = require('../smooth-pro@setup/inputsrc.js');
const NOW = 1798570000;
const iso = s => new Date(s * 1000).toISOString();
const claude = (uuid, resets) => JSON.stringify({ oauthAccount: { accountUuid: 'a' }, cachedUsageUtilization: { fetchedAtMs: (NOW - 60) * 1000, accountUuid: uuid, utilization: { five_hour: { utilization: 20, resets_at: iso(resets) }, seven_day: { utilization: 48, resets_at: iso(NOW + 9e4) }, seven_day_opus: null } } });
test('claude: what is left, for the current account only', () => {
    const p = parseClaude(claude('a', NOW + 100), NOW);
    assert.deepEqual(p.windows.map(w => [w.label, w.leftPct]), [['Phiên', 80], ['Tuần', 52]]);
    assert.equal(p.seen, NOW - 60);
    assert.equal(parseClaude(claude('b', NOW + 100), NOW), null);
    assert.equal(parseClaude('{', NOW), null);
});
test('claude: a window that was reset since is dropped, not shown as fact', () => {
    assert.deepEqual(parseClaude(claude('a', NOW - 1), NOW).windows.map(w => w.label), ['Tuần']);
});
test('codex: last valid line wins', () => {
    const l = u => JSON.stringify({ payload: { rate_limits: { primary: { used_percent: u, window_minutes: 300, resets_in_seconds: 60 }, secondary: { used_percent: 0, window_minutes: 10080, resets_at: NOW + 5 } } } });
    const p = parseCodex(`${l(10)}\n${l(46)}\n{"rate_limits" broken`, NOW, NOW);
    assert.deepEqual(p.windows.map(w => [w.label, w.leftPct, w.resetsAt]), [['Phiên', 54, NOW + 60], ['Tuần', 100, NOW + 5]]);
    assert.equal(parseCodex('', NOW, NOW), null);
});
test('agy: groups, order, main number', () => {
    const b = (window, f) => ({ window, remaining_fraction: f, reset_time: iso(NOW + 500) });
    const p = parseAgy(JSON.stringify({ command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [b('weekly', 0.76), b('5h', 0.57)] }, { name: 'Claude and GPT models', buckets: [b('weekly', 0.5), b('5h', 0)] }] } } }), NOW);
    assert.deepEqual(p.windows.map(w => [w.label, Math.round(w.leftPct)]), [['Gemini · 5h', 57], ['Gemini · 7d', 76], ['Claude & GPT · 5h', 0], ['Claude & GPT · 7d', 50]]);
    assert.equal(Math.round(mainLeft({ id: 'antigravity', windows: p.windows })), 57);
    assert.equal(mainLeft({ id: 'claude', windows: [] }), null);
    assert.equal(parseAgy('{"command":{"name":"x"}}', NOW), null);
});
test('bluez objects', () => {
    const d = readObjects({ '/h': { 'org.bluez.Adapter1': { Powered: true } }, '/h/1': { 'org.bluez.Device1': { Alias: 'AirPods', Paired: true, Connected: false } }, '/h/2': { 'org.bluez.Device1': { Alias: 'L80', Paired: true, Connected: true }, 'org.bluez.Battery1': { Percentage: 80 } }, '/h/3': { 'org.bluez.Device1': { Alias: 'stranger', Paired: false, Connected: false } } });
    assert.deepEqual(d.devices.map(x => [x.name, x.battery]), [['L80', 80], ['AirPods', null]]);
    assert.equal(d.powered, true);
    assert.equal(readObjects({}).available, false);
});
test('input source labels', () => {
    assert.deepEqual(lang({ type: 'xkb', id: 'us', xkbLayout: 'us' }), { top: 'ENG', bottom: 'US', name: 'us' });
    assert.equal(lang({ type: 'ibus', id: 'Bamboo', displayName: 'Vietnamese (Bamboo)' }).top, 'VIE');
    assert.equal(lang(null).top, '');
});
