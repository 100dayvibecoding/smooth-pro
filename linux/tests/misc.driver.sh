# Tooltips, volume, a full bar on a narrow screen, auto-hide, long titles.
. "$T/lib.sh"
TITLE="Một bài hát có tên rất là dài để thử cắt chữ <b>& kỳ lạ" python3 "$T/fake_mpris.py" "$OUT/mpris.log" & MP=$!; python3 "$T/fake_tray.py" "$OUT/tray.log" 2>/dev/null & TR=$!
sleep 3
hover smooth-pro-status-bt; sleep 1; check "tooltip" "$(js "(()=>{const t=F('smooth-pro-tooltip');return t.visible+t.text})()")" "truePin Bluetooth · L80"; shot tip
xdotool mousemove 960 300; sleep .4
overlap() { js "(()=>{const n=['pill','apps','cpu','ram','net','ai','media','tray','status'].filter(k=>$B.islands[k].on).map(k=>$B.islands[k].target); let bad=0; n.forEach((a,i)=>{ if(i&&a.x<n[i-1].x+n[i-1].w+3) bad++; }); const l=n[n.length-1]; return bad+' '+(l.x+l.w)+' '+n[0].x; })()"; }
check "no overlap, 8px at both ends" "$(overlap)" "0 1912 8"
js "(()=>{$B._monitor=()=>({x:0,y:0,width:1280,height:1080}); $B._layout(null); return 1})()" >/dev/null; sleep .8
check "narrow screen: still no overlap" "$(overlap)" "0 1272 8"; js "'hidden: '+[...$B._dropped]+' apps: '+$B._slots.size"; shot narrow
js "(()=>{delete $B._monitor; $B._layout(null); global.__smoothProController._flashVolume(); return 1})()" >/dev/null; sleep .6; check "volume pill" "$(js "$B.pillState")" volume; shot volume
sleep 2; check "back to the house" "$(js "$B.pillState+Math.round($B.islands.pill.target.w)")" idle42
js "(()=>{global.__smoothProController.toggleAutohide(); return 1})()" >/dev/null
python3 -c 'import gi; gi.require_version("Gtk","3.0"); from gi.repository import Gtk; w=Gtk.Window(title="x"); w.maximize(); w.show_all(); Gtk.main()' 2>"$OUT/win.err" & W=$!; waitfor "$B.visible" false >/dev/null; sleep 1
check "auto-hide: covered bar goes" "$(js "$B.visible")" false; js "'windows: '+global.get_window_actors().map(w=>{const r=w.meta_window.get_frame_rect();return [w.meta_window.get_window_type(),r.x,r.y,r.width,r.height].join()}).join(' ')+' overlap='+$B._windowsOverlap()+' auto='+$B.autohide"
xdotool mousemove 960 1079; sleep .9; check "auto-hide: the edge brings it back" "$(js "$B.visible")" true
kill $W $MP $TR; crashed && { echo "FAIL Cinnamon died"; fail=1; }; exit $fail
