'use strict';
// The current keyboard input source as two short lines, like "ENG / US" on Windows.

const THREE = { en: 'ENG', us: 'ENG', gb: 'ENG', vi: 'VIE', vn: 'VIE', ja: 'JPN', jp: 'JPN', ko: 'KOR', kr: 'KOR', zh: 'CHN', cn: 'CHN', fr: 'FRA', de: 'DEU', es: 'SPA', ru: 'RUS' };
const VIET = /bamboo|unikey|teni|viet|lotus/i;

// pure: {type, id, shortName, xkbLayout, displayName} -> {top, bottom, name}
function describe(s) {
    if (!s) {
        return { top: '', bottom: '', name: '' };
    }
    const id = String(s.id || '');
    const layout = String(s.xkbLayout || (s.type === 'xkb' ? id.split('+')[0] : 'us') || 'us').toLowerCase();
    if (s.type === 'ibus') {
        const viet = VIET.test(id) || VIET.test(String(s.displayName || ''));
        const short = String(s.shortName || id).replace(/[^\p{L}]/gu, '').slice(0, 3).toUpperCase();
        return { top: viet ? 'VIE' : THREE[short.toLowerCase()] || short, bottom: layout.toUpperCase().slice(0, 3), name: s.displayName || id };
    }
    return { top: THREE[layout] || layout.toUpperCase().slice(0, 3), bottom: layout.toUpperCase().slice(0, 3), name: s.displayName || id };
}

class InputSource {
    constructor(onChange) {
        this._onChange = onChange;
        this._ids = [];
        this._mgr = imports.ui.keyboardManager.getInputSourceManager();
        for (const sig of ['current-source-changed', 'sources-changed']) {
            this._ids.push(this._mgr.connect(sig, () => this._onChange && this._onChange()));
        }
    }

    get data() {
        const cur = this._mgr.currentSource;
        return { ...describe(cur), count: Object.keys(this._mgr.inputSources || {}).length };
    }

    next() {
        const all = this._mgr.inputSources || {};
        const keys = Object.keys(all);
        const cur = this._mgr.currentSource;
        if (keys.length > 1 && cur) {
            const at = keys.indexOf(String(cur.index));
            this._mgr.activateInputSourceIndex(Number(keys[(at + 1) % keys.length]));
        }
    }

    destroy() {
        this._onChange = null;
        for (const id of this._ids) {
            this._mgr.disconnect(id);
        }
        this._ids = [];
    }
}

module.exports = { InputSource, describe };
