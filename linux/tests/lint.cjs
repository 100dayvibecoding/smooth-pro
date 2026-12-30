'use strict';
// Static guard against the patterns that crashed or broke the desktop.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'smooth-pro@setup');
const files = [];
(function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p);
    }
})(root);
let bad = 0;
const fail = (f, line, msg) => { bad++; console.log(`${path.relative(root, f)}:${line}: ${msg}`); };
for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    const lineAt = i => t.slice(0, i).split('\n').length;
    for (const m of t.matchAll(/new St\.(?:Bin|Button)\(\{/g)) {
        let i = m.index + m[0].length, d = 1, own = '';
        for (; d && i < t.length; i++) {
            if ('{['.includes(t[i])) d++;
            else if ('}]'.includes(t[i])) d--;
            else if (d === 1) own += t[i];
        }
        if (/ActorAlign/.test(own)) fail(f, lineAt(m.index), 'St.Bin/St.Button aligned with Clutter.ActorAlign (use St.Align)');
    }
    for (const m of t.matchAll(/((?:this\.)?\w+)\.add_(?:child|actor)\(/g)) {
        const name = m[1].replace('.', '\\.');
        const defs = [...t.slice(0, m.index).matchAll(new RegExp(`(?<![\\w.])${name}\\s*=\\s*([^;\\n]*)`, 'g'))];
        const last = defs.length ? defs[defs.length - 1][1] : '';
        if (/^new St\.(Bin|Button)\(|\b(K|kit|this|this\.K)\.(bin|disc|button|iconButton|textButton)\(/.test(last)) {
            fail(f, lineAt(m.index), `${m[1]} is an St.Bin/St.Button: use set_child, not add_child`);
        }
    }
    for (const m of t.matchAll(/spawn_command_line_sync|GLib\.spawn_sync|load_contents\(|call_sync\(/g)) fail(f, lineAt(m.index), `blocking call ${m[0]}`);
}
console.log(bad ? `lint: ${bad} problem(s)` : 'lint: ok');
process.exit(bad ? 1 : 0);
