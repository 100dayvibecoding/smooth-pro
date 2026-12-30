"""A few XApp tray icons; clicks are logged to argv[1]."""
import sys, gi
gi.require_version("XApp", "1.0"); gi.require_version("Gtk", "3.0")
from gi.repository import XApp, Gtk
keep = []
def log(i, x, y, button, t, pos, n):
    open(sys.argv[1], "a").write(f"{n} {button}\n")
for n, tip in [("bluetooth", "Bluetooth"), ("firefox", "Firefox"), ("telegram", "Telegram"), ("mail-unread", "Thư"), ("audio-x-generic", "Nhạc"), ("weather-clear", "Trời"), ("input-keyboard-symbolic", "Bamboo")]:
    i = XApp.StatusIcon(); i.set_icon_name(n); i.set_tooltip_text(tip); i.set_name(n); i.set_visible(True)
    i.connect("button-press-event", log, n); keep.append(i)
Gtk.main()
