"""Paint argv[1] on the root window (cinnamon-settings-daemon needs a session manager to do it)."""
import sys, gi
gi.require_version("CinnamonDesktop", "3.0"); gi.require_version("Gtk", "3.0")
from gi.repository import CinnamonDesktop as CD, Gtk, Gdk, CDesktopEnums
s = Gdk.Screen.get_default(); bg = CD.BG()
bg.set_filename(sys.argv[1]); bg.set_placement(CDesktopEnums.BackgroundStyle.ZOOM)
bg.set_color(CDesktopEnums.BackgroundShading.SOLID, Gdk.Color(0, 0, 0), Gdk.Color(0, 0, 0))
r = s.get_root_window()
CD.BG.set_surface_as_root(s, bg.create_surface(r, s.get_width(), s.get_height(), True))
Gdk.flush()
