'use strict';

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const DEFAULT_STATE = {
    theme: 'light',
    quiet: false,
    // True while this extension has switched the system's notifications off.
    muted: false,
    snapEnabled: true,
    // v2: the island palette theme (dark by default, like the upstream banner) and auto-hide.
    paletteTheme: 'dark',
    autohide: false,
    todos: [],
    agenda: [],
};

class StateStore {
    constructor(onLoaded) {
        this._dir = GLib.build_filenamev([GLib.get_user_config_dir(), 'smooth-pro-linux']);
        this._path = GLib.build_filenamev([this._dir, 'state.json']);
        this._file = Gio.File.new_for_path(this._path);
        this._cancellable = new Gio.Cancellable();
        this._decoder = new TextDecoder('utf-8');
        this._encoder = new TextEncoder();
        this._destroyed = false;
        this._saveTimerId = 0;
        this.data = {
            ...DEFAULT_STATE,
            todos: DEFAULT_STATE.todos.map(t => ({ ...t })),
            agenda: [],
        };
        this._load(onLoaded);
    }

    _load(onLoaded) {
        this._file.load_contents_async(this._cancellable, (f, res) => {
            if (this._destroyed || this._cancellable.is_cancelled()) {
                return;
            }
            try {
                const [ok, bytes] = f.load_contents_finish(res);
                if (ok && bytes) {
                    const parsed = JSON.parse(this._decoder.decode(bytes));
                    if (parsed && typeof parsed === 'object') {
                        this.data.theme = parsed.theme === 'dark' ? 'dark' : 'light';
                        this.data.quiet = Boolean(parsed.quiet);
                        this.data.muted = Boolean(parsed.muted);
                        this.data.snapEnabled = parsed.snapEnabled !== false;
                        this.data.paletteTheme = parsed.paletteTheme === 'light' ? 'light' : 'dark';
                        this.data.autohide = Boolean(parsed.autohide);
                        if (Array.isArray(parsed.todos)) {
                            this.data.todos = parsed.todos.slice(0, 30);
                        }
                        if (Array.isArray(parsed.agenda)) {
                            this.data.agenda = parsed.agenda.slice(-60);
                        }
                        if ('stash' in parsed) {
                            // v2 kept a clipboard history here, secrets included: rewrite the file without it.
                            this.scheduleSave();
                        }
                    }
                }
            } catch (_e) {
                // First run or unreadable file: keep defaults.
            }
            if (!this._destroyed && onLoaded) {
                onLoaded(this.data);
            }
        });
    }

    scheduleSave() {
        if (this._destroyed) {
            return;
        }
        if (this._saveTimerId) {
            GLib.Source.remove(this._saveTimerId);
        }
        this._saveTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            this._saveTimerId = 0;
            this.saveNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    saveNow() {
        if (this._destroyed) {
            return;
        }
        try {
            GLib.mkdir_with_parents(this._dir, 0o755);
            const raw = JSON.stringify(this.data, null, 2);
            const bytes = new GLib.Bytes(this._encoder.encode(raw));
            this._file.replace_contents_bytes_async(
                bytes, null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null,
                (f, res) => {
                    try {
                        f.replace_contents_finish(res);
                    } catch (_e) {
                        // Best-effort persistence.
                    }
                }
            );
        } catch (_e) {
            // Ignore write errors in sandboxed/read-only dirs.
        }
    }

    addTodo(text) {
        const clean = String(text || '').trim();
        if (!clean) {
            return false;
        }
        this.data.todos.unshift({ id: Date.now(), text: clean.slice(0, 140), done: false });
        this.data.todos = this.data.todos.slice(0, 30);
        this.scheduleSave();
        return true;
    }

    toggleTodo(id) {
        const item = this.data.todos.find(t => t.id === id);
        if (item) {
            item.done = !item.done;
            this.scheduleSave();
        }
    }

    removeTodo(id) {
        this.data.todos = this.data.todos.filter(t => t.id !== id);
        this.scheduleSave();
    }

    destroy() {
        this._destroyed = true;
        if (this._saveTimerId) {
            GLib.Source.remove(this._saveTimerId);
            this._saveTimerId = 0;
        }
        this._cancellable.cancel();
    }
}

module.exports = { StateStore };
