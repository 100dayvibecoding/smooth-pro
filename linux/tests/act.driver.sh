# Everything a hand can do on the panels, with the clicks that used to kill the desktop.
. "$T/lib.sh"
python3 "$T/fake_mpris.py" "$OUT/mpris.log" & MP=$!; python3 "$T/fake_tray.py" "$OUT/tray.log" 2>/dev/null & TR=$!
sleep 3
click smooth-pro-pill; waitfor "($P._cur||{}).name" home >/dev/null; sleep .3
click smooth-pro-tab-notes; sleep .3; click smooth-pro-tab-todo; sleep .3
click smooth-pro-todo-entry; xdotool type --delay 15 "mua sua"; xdotool key Return; sleep .4
check "todo saved" "$(js "global.__smoothProController._state.data.todos.length")" 1
hover smooth-pro-todo-entry; js "(()=>{const x=all(global.stage,'smooth-pro-todo-remove')[0]; const [a,b,c,d]=R(x); return Math.round(a+c/2)+' '+Math.round(b+d/2)})()" > "$OUT/x"; xdotool mousemove $(cat "$OUT/x") click 1; sleep .4
check "todo removed by its cross" "$(js "global.__smoothProController._state.data.todos.length")" 0
click smooth-pro-agenda-entry; xdotool type --delay 15 "an trua 13:00"; xdotool key Return; sleep .4
check "agenda saved" "$(js "global.__smoothProController._state.data.agenda.map(a=>a.time+a.title).join()")" "13:00an trua"
click smooth-pro-timer-25; sleep .5; check "timer in the bar" "$(js "$B.pillState")" timer; shot timer
DN() { gsettings get org.cinnamon.desktop.notifications display-notifications; }
check "focus mutes the system" "$(DN)" false
click smooth-pro-timer-cancel; sleep .4; check "timer stopped" "$(js "$B.pillState")" idle
check "and unmutes it" "$(DN)" true
click smooth-pro-play; sleep .4; check "player got it" "$(tail -1 "$OUT/mpris.log")" PlayPause
click smooth-pro-media-play; sleep .4; check "bar button too" "$(grep -c PlayPause "$OUT/mpris.log")" 2
click smooth-pro-status-volume; check "switch to Quick" "$(waitfor "($P._cur||{}).name" quick)" quick; sleep .3
click smooth-pro-toggle-quiet; sleep .3; check "quiet on" "$(js "global.__smoothProController._state.data.quiet")" true
click smooth-pro-toggle-quiet; sleep .3
click smooth-pro-toggle-theme; sleep .5; shot light; check "light theme" "$(js "global.__smoothProController._theme()")" light
click smooth-pro-toggle-theme; sleep .5
click smooth-pro-outputs; sleep .4; shot outputs
click smooth-pro-tile-bt-more; check "Bluetooth panel" "$(waitfor "($P._cur||{}).name" bluetooth)" bluetooth; sleep .3
check "the arrow leaves the adapter alone" "$(cat "$OUT/bluez.log" 2>/dev/null | grep -c Powered)" 0
click smooth-pro-bt-switch; sleep .6; check "adapter told" "$(js "global.__smoothProController._bt.data.powered")" false
click smooth-pro-bt-switch; sleep .6; click smooth-pro-bt-device; sleep .6; cat "$OUT/bluez.log"
click smooth-pro-bt-back; check "back to Quick" "$(waitfor "($P._cur||{}).name" quick)" quick
click smooth-pro-tray-icon; sleep .4; check "tray click reaches the app" "$(wc -l < "$OUT/tray.log")" 1
xdotool mousemove 960 300 click 1; sleep .5; check "press outside closes" "$(cur)" ""
kill $MP; sleep .8; check "music island leaves with the player" "$(js "$B.islands.media.on")" false
ev "imports.ui.main.notify('Tin moi','noi dung')" >/dev/null; sleep .5; check "toast" "$(js "$B.pillState")" toast; shot toast
check "unread" "$(js "global.__smoothProController._unread>0")" true
click smooth-pro-status-bell; check "bell opens Home" "$(waitfor "($P._cur||{}).name" home)" home; sleep .3; shot notes
check "read now" "$(js "global.__smoothProController._unread")" 0
crashed && { echo "FAIL Cinnamon died"; fail=1; }
kill $TR; exit $fail
