#!/usr/bin/env bash
# Install, update or remove Smooth Pro for Linux Mint Cinnamon (current user only, no root).
# usage: ./install.sh            install or update, then switch it on
#        ./install.sh --remove   switch it off (the Cinnamon panel comes back) and delete it
set -euo pipefail
ID=smooth-pro@setup
SRC=$(cd "$(dirname "$0")" && pwd)/$ID
DIR=${XDG_DATA_HOME:-$HOME/.local/share}/cinnamon/extensions
command -v cinnamon >/dev/null || { echo "Cinnamon was not found." >&2; exit 1; }

enabled() { # on|off: edit the list of enabled extensions, leaving the others as they are
  python3 - "$ID" "$1" <<'P'
import sys
from gi.repository import Gio
s = Gio.Settings.new("org.cinnamon"); uid, state = sys.argv[1:]
now = list(s.get_strv("enabled-extensions"))
new = [x for x in now if x != uid] + ([uid] if state == "on" else [])
if (uid in now) != (state == "on"):
    s.set_strv("enabled-extensions", new); Gio.Settings.sync()
P
}

if [ "${1:-}" = --remove ]; then
  enabled off; sleep 1
  rm -rf -- "${DIR:?}/$ID"
  echo "Smooth Pro was removed. Your to-dos stay in ~/.config/smooth-pro-linux."
  exit 0
fi

mkdir -p "$DIR"
NEW=$(mktemp -d "$DIR/.smooth-pro.XXXXXX"); trap 'rm -rf -- "$NEW"' EXIT
cp -r "$SRC" "$NEW/"
UPDATE=0; [ -d "$DIR/$ID" ] && { UPDATE=1; mv "$DIR/$ID" "$NEW/old"; }
mv "$NEW/$ID" "$DIR/$ID"
if [ $UPDATE = 1 ]; then
  gdbus call --session --dest org.Cinnamon --object-path /org/Cinnamon \
    --method org.Cinnamon.ReloadXlet "$ID" EXTENSION >/dev/null 2>&1 || true
fi
enabled on
echo "Smooth Pro is installed. To remove it: $0 --remove"
