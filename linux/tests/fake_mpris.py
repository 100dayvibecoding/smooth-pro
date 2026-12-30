"""Minimal MPRIS player used by the integration test. Logs method calls to argv[1]."""
import os, sys, time
import dbus, dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

PLAYER = "org.mpris.MediaPlayer2.Player"
PROPS = "org.freedesktop.DBus.Properties"
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
name = dbus.service.BusName("org.mpris.MediaPlayer2.fake", bus)


T0 = time.time()


class Player(dbus.service.Object):
    status = "Playing"

    def props(self, iface):
        if iface != PLAYER:
            return {"Identity": "Fake", "CanRaise": False, "CanQuit": False}
        meta = dbus.Dictionary({
            "mpris:trackid": dbus.ObjectPath("/t/1"),
            "mpris:length": dbus.Int64(285_000_000),
            "mpris:artUrl": "file://" + os.environ.get("ART", "/nonexistent"),
            "xesam:title": os.environ.get("TITLE", "Demo song"),
            "xesam:artist": dbus.Array(["Demo artist"], signature="s"),
        }, signature="sv")
        return {"PlaybackStatus": self.status, "Metadata": meta, "Position": dbus.Int64(36_000_000 + int((time.time() - T0) * 1e6)),
                "CanGoNext": True, "CanGoPrevious": True, "CanPlay": True, "CanPause": True,
                "CanControl": True, "CanSeek": True, "Rate": 1.0, "Volume": 1.0}

    def log(self, what):
        with open(sys.argv[1], "a") as f:
            f.write(what + "\n")

    @dbus.service.method(PROPS, in_signature="ss", out_signature="v")
    def Get(self, iface, prop):
        return self.props(iface)[prop]

    @dbus.service.method(PROPS, in_signature="s", out_signature="a{sv}")
    def GetAll(self, iface):
        return self.props(iface)

    @dbus.service.signal(PROPS, signature="sa{sv}as")
    def PropertiesChanged(self, iface, changed, invalid):
        pass

    @dbus.service.method(PLAYER)
    def PlayPause(self):
        self.log("PlayPause")
        self.status = "Paused" if self.status == "Playing" else "Playing"
        self.PropertiesChanged(PLAYER, {"PlaybackStatus": self.status}, [])

    @dbus.service.method(PLAYER)
    def Next(self):
        self.log("Next")

    @dbus.service.method(PLAYER)
    def Previous(self):
        self.log("Previous")


Player(bus, "/org/mpris/MediaPlayer2")
GLib.MainLoop().run()
