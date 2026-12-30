#!/usr/bin/env bash
# Boot a throwaway Cinnamon on its own X display, session bus, HOME and runtime dir.
# Never touches the logged-in desktop. usage: tests/iso.sh <outdir> <extension-dir|-> <driver|->
set -u
mkdir -p "$1"; OUT=$(realpath "$1"); EXT=$2; DRV=$3
[ "$EXT" = - ] || EXT=$(realpath "$EXT"); [ "$DRV" = - ] || DRV=$(realpath "$DRV")
H=$(mktemp -d); R=$(mktemp -d); chmod 700 "$R"
exec 7<> <(:); Xvfb -displayfd 7 -screen 0 1920x1080x24 +extension GLX 2>"$OUT/xvfb.log" & XP=$!
read -r -t 10 N <&7 || { echo "Xvfb failed"; kill $XP; exit 1; }
mkdir -p "$H/.local/share/cinnamon/extensions" "$H/.config"; EN="[]"
for d in .local/share/fonts; do [ -e "$HOME/$d" ] && ln -s "$HOME/$d" "$H/$d"; done  # read-only: the same fonts as the user
python3 "$(dirname "$0")/fixtures.py" "$H"
if [ "$EXT" != - ]; then cp -r "$EXT" "$H/.local/share/cinnamon/extensions/"; EN="'$(basename "$EXT")'"
  for x in ${EXTRA:-}; do cp -r "$HOME/.local/share/cinnamon/extensions/$x" "$H/.local/share/cinnamon/extensions/"; EN="'$x',$EN"; done; EN="[$EN]"; fi
env -i PATH="$H/bin:/usr/bin:/bin" HOME="$H" USER="$USER" LANG=en_US.UTF-8 DISPLAY=":$N" XDG_RUNTIME_DIR="$R" \
  XDG_CURRENT_DESKTOP=X-Cinnamon XDG_SESSION_TYPE=x11 XDG_DATA_DIRS=/usr/share/cinnamon:/usr/local/share:/usr/share \
  LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1 GVFS_DISABLE_FUSE=1 OUT="$OUT" EN="$EN" DRV="$DRV" T="$(dirname "$(realpath "$0")")" \
  timeout 55 dbus-run-session -- bash -c '
    # Private system bus: tests can never reach the real Bluetooth adapter, power or login manager.
    exec 6<> <(:); dbus-daemon --session --nofork --print-address=6 & SB=$!; read -r -t 5 SYS <&6; export DBUS_SYSTEM_BUS_ADDRESS="$SYS"
    python3 "$T/fake_bluez.py" "$OUT/bluez.log" >/dev/null 2>"$OUT/bluez.err" & FB=$!
    gsettings set org.cinnamon enabled-extensions "$EN"
    gsettings set org.cinnamon panels-enabled "[\"1:0:top\"]"
    gsettings set org.cinnamon panels-height "[\"1:32\"]"
    gsettings set org.cinnamon.desktop.interface icon-theme Mint-Y-Blue
    gsettings set org.cinnamon.theme name Mint-Y-Dark
    gsettings set org.cinnamon.desktop.background picture-options zoom
    gsettings set org.cinnamon.desktop.background picture-uri "file://$T/wallpaper-dark.png"
    gsettings set org.cinnamon favorite-apps "[\"nemo.desktop\",\"firefox.desktop\",\"org.gnome.Terminal.desktop\",\"xed.desktop\",\"org.gnome.Calculator.desktop\",\"cinnamon-settings.desktop\",\"google-chrome.desktop\"]"
    python3 "$T/wallpaper.py" "$T/wallpaper-dark.png" 2>"$OUT/wallpaper.err"
    cinnamon >"$OUT/cinnamon.log" 2>&1 & CP=$!
    ev() { gdbus call --session --dest org.Cinnamon --object-path /org/Cinnamon --method org.Cinnamon.Eval "$1" 2>&1; }
    export -f ev; ok=0
    for i in $(seq 60); do ev "Main.panelManager.panels.filter(p=>p).length>0 && Main.layoutManager.primaryMonitor.width" | grep -q "true, .1920" && { ok=1; break; }; sleep 0.25; done
    if [ $ok = 0 ]; then echo "FAIL cinnamon not ready"; rc=1
    elif [ "$DRV" != - ]; then sleep 1; bash "$DRV"; rc=$?
    else sleep 1; scrot -o "$OUT/boot.png"; echo "ready"; rc=0; fi
    kill $CP $FB $SB 2>/dev/null; exit $rc
  ' 2>"$OUT/session.log"; RC=$?
kill $XP 2>/dev/null
fusermount3 -u "$R/doc" 2>/dev/null; fusermount3 -u "$R/gvfs" 2>/dev/null
rm -rf --one-file-system "$H" "$R" 2>/dev/null
exit $RC
