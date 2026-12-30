# install.sh on a clean desktop, again as an update, then --remove. Run with "-" as the extension.
. "$T/lib.sh"
I="$T/../install.sh"; D=$HOME/.local/share/cinnamon/extensions/smooth-pro@setup
gsettings set org.cinnamon enabled-extensions "['other@one']"; sleep 1  # two quick writes make Cinnamon load an extension twice
up() { waitfor "!!(global.__smoothProController && $B.islands.status)" true; }
bars() { js "all(global.stage,'smooth-pro-pill').length"; }
bash "$I"; check "installed and running" "$(up)" true
check "other extensions kept" "$(gsettings get org.cinnamon enabled-extensions)" "['other@one', 'smooth-pro@setup']"
bash "$I"; sleep 2; check "update: still running" "$(up)" true; check "update: one bar" "$(bars)" 1
check "no temporary folder left" "$(ls -A "$(dirname "$D")" | tr '\n' ' ')" "smooth-pro@setup "
bash "$I" --remove; sleep 1
check "removed: files" "$([ -e "$D" ] && echo there || echo gone)" gone; check "removed: no bar" "$(bars)" 0
check "removed: Cinnamon panel back" "$(js "Main.panelManager.panels.filter(p=>p&&p.actor.visible).length")" 1
check "removed: others kept" "$(gsettings get org.cinnamon enabled-extensions)" "['other@one']"
crashed && { echo "FAIL Cinnamon died"; fail=1; }
exit $fail
