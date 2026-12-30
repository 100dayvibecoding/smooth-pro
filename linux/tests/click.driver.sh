# Pictures of the bar and every panel, plus the centring check.
. "$T/lib.sh"
ART="$HOME/cover.png" python3 "$T/fake_mpris.py" "$OUT/mpris.log" & MP=$!
python3 "$T/fake_tray.py" "$OUT/tray.log" 2>/dev/null & TR=$!
sleep 3.5
xdotool mousemove 960 400; sleep .3
one() { check "$1 open" "$(waitfor "(global.__smoothProController._panels._cur||{}).name" $1)" $1; sleep .6; shot $1; d=$(discs); echo "$1 $d"; case "$d" in *none) ;; *) fail=1;; esac; }
click smooth-pro-pill; one home
click smooth-pro-start-btn; one start
click smooth-pro-status-volume; one quick
click smooth-pro-tile-bt-more; one bluetooth
click smooth-pro-tray-chevron; one tray
xdotool key Escape; sleep .5
check "Escape closes" "$(js "all(global.stage,'smooth-pro-panel').length")" 0
kill $MP $TR; exit $fail
