# Pictures of the bar and every panel, plus the centring check.
. "$T/lib.sh"
ART="$HOME/cover.png" python3 "$T/fake_mpris.py" "$OUT/mpris.log" & MP=$!
python3 "$T/fake_tray.py" "$OUT/tray.log" 2>/dev/null & TR=$!
sleep 3.5
xdotool mousemove 960 400; sleep .3; shot bar
for n in cpu ram net ai media; do hover smooth-pro-$n; sleep .9; shot $n; echo "$n $(discs)"; done
check "one glass for five panels" "$(js "all(global.stage,'smooth-pro-panel').length")" 1
xdotool mousemove 960 200; sleep 1
check "closed after leaving" "$(js "all(global.stage,'smooth-pro-panel').length")" 0
kill $MP $TR; exit $fail
