"""Fake BlueZ on a private bus: L80 (connected, 80%) and AirPods Pro (paired). Logs calls to argv[1]."""
import sys
import dbus, dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

DBusGMainLoop(set_as_default=True)
bus = dbus.SystemBus()
name = dbus.service.BusName("org.bluez", bus)
A, D, B = "org.bluez.Adapter1", "org.bluez.Device1", "org.bluez.Battery1"
P = "org.freedesktop.DBus.Properties"
OBJ = {
    "/org/bluez/hci0": {A: {"Powered": True, "Alias": "test", "Address": "00:00:00:00:00:00", "Discovering": False}},
    "/org/bluez/hci0/dev_1": {D: {"Alias": "L80", "Name": "L80", "Icon": "audio-headset", "Paired": True, "Connected": True, "Address": "00:00:00:00:00:01"}, B: {"Percentage": dbus.Byte(80)}},
    "/org/bluez/hci0/dev_2": {D: {"Alias": "AirPods Pro", "Name": "AirPods Pro", "Icon": "audio-headphones", "Paired": True, "Connected": False, "Address": "00:00:00:00:00:02"}},
}


def log(line):
    with open(sys.argv[1], "a") as f:
        f.write(line + "\n")


def sv(d):
    return dbus.Dictionary(d, signature="sv")


class Root(dbus.service.Object):
    @dbus.service.method("org.freedesktop.DBus.ObjectManager", out_signature="a{oa{sa{sv}}}")
    def GetManagedObjects(self):
        return dbus.Dictionary({dbus.ObjectPath(p): dbus.Dictionary({i: sv(v) for i, v in o.items()}, signature="sa{sv}") for p, o in OBJ.items()}, signature="oa{sa{sv}}")


class Node(dbus.service.Object):
    def __init__(self, path):
        super().__init__(bus, path)
        self.path = path

    @dbus.service.method(P, in_signature="ss", out_signature="v")
    def Get(self, i, k):
        return OBJ[self.path][i][k]

    @dbus.service.method(P, in_signature="s", out_signature="a{sv}")
    def GetAll(self, i):
        return sv(OBJ[self.path].get(i, {}))

    @dbus.service.method(P, in_signature="ssv")
    def Set(self, i, k, v):
        log(f"Set {self.path} {k} {v}")
        OBJ[self.path][i][k] = v
        self.PropertiesChanged(i, {k: v}, [])

    @dbus.service.signal(P, signature="sa{sv}as")
    def PropertiesChanged(self, i, c, inv):
        pass

    def _conn(self, on):
        log(f"{'Connect' if on else 'Disconnect'} {self.path}")
        OBJ[self.path][D]["Connected"] = on
        self.PropertiesChanged(D, {"Connected": on}, [])

    @dbus.service.method(D)
    def Connect(self):
        self._conn(True)

    @dbus.service.method(D)
    def Disconnect(self):
        self._conn(False)


root = Root(bus, "/")
nodes = [Node(p) for p in OBJ]
print("ready", flush=True)
GLib.MainLoop().run()
