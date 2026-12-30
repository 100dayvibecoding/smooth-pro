'use strict';
// Clock texts that follow the system's 12/24-hour and date settings.

const { Gio, GLib } = imports.gi;
let settings = null;

function use24h() {
    if (!settings) {
        settings = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.interface' });
    }
    return settings.get_boolean('clock-use-24h');
}

function timeText() {
    return GLib.DateTime.new_now_local().format(use24h() ? '%H:%M' : '%-I:%M %p');
}

// The locale's short date, always with a four-digit year.
function dateText() {
    const now = GLib.DateTime.new_now_local();
    const s = now.format('%x');
    const year = String(now.get_year());
    return s.includes(year) ? s : s.replace(new RegExp(`${year.slice(2)}$`), year);
}

module.exports = { timeText, dateText, use24h };
