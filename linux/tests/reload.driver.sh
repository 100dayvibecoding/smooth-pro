# Fast clicks, rebuilds in the middle of motion, enable/disable three times, nothing left behind.
. "$T/lib.sh"
sleep 2
for i in 1 2 3 4 5 6; do for n in smooth-pro-pill smooth-pro-start-btn smooth-pro-status-volume; do xdotool mousemove $(js "mid('$n')") click 1; done; done; sleep .5
for n in cpu ram net ai cpu ram; do xdotool mousemove $(js "mid('smooth-pro-$n')"); sleep .16; done; sleep .5
js "(()=>{const c=global.__smoothProController; c._openPanel('home'); c.toggleTheme(); c._openPanel('quick'); c.toggleTheme(); c._panels.close(); c._openPanel('start'); return 1})()" >/dev/null; sleep .5
crashed && { echo "FAIL Cinnamon died"; exit 1; }
X=imports.ui.extension; U=smooth-pro@setup
for i in 1 2 3; do ev "$X.unloadExtension('$U', $X.Type.EXTENSION, false, false)" >/dev/null; sleep .5
  check "off $i: no actor left" "$(js "(()=>{let n=0; const w=a=>{ if(/^smooth-pro/.test(a.name||'')) n++; a.get_children().forEach(w); }; w(global.stage); return n;})()")" 0
  check "off $i: system panel back" "$(js "Main.panelManager.panels.filter(p=>p&&p.actor.visible).length")" 1
  ev "$X.loadExtension('$U', $X.Type.EXTENSION)" >/dev/null; sleep 1.4
  check "on $i" "$(js "!!(global.__smoothProController && $B.islands.status)")" true; done
crashed && { echo "FAIL Cinnamon died"; fail=1; }
exit $fail
