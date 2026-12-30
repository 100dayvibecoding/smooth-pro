# Home <-> Start by click, many times, with a trace of who closed what.
. "$T/lib.sh"
ev "(()=>{ const p=$P; global.__log=[]; const t=()=>Math.round(imports.gi.GLib.get_monotonic_time()/1000)%100000; for (const m of ['open','close','toggle','_retire']) { const o=p[m].bind(p); p[m]=(...a)=>{ global.__log.push(t()+' '+m+' '+(typeof a[0]==='string'?a[0]:(a[0]&&a[0].name)||'')); return o(...a); }; } global.stage.connect('captured-event',(_s,e)=>{ if(e.type()===imports.gi.Clutter.EventType.BUTTON_PRESS) global.__log.push(t()+' press '+e.get_coords().map(Math.round)+' '+$B.opensPanelAt(...e.get_coords())); return false; }); })()" >/dev/null
sleep 2; js "global.__smoothProController._state.data.quiet=true" >/dev/null; waitfor "$B.pillState" idle >/dev/null; sleep 5.5
for i in 1 2 3 4 5 6 7 8; do
  for n in pill:home start-btn:start; do js "global.__log=[]" >/dev/null; click smooth-pro-${n%:*}; g=$(waitfor "($P._cur||{}).name" ${n#*:}); [ "$g" = ${n#*:} ] || { fail=1; echo "FAIL $i ${n#*:} got $g: $(js "global.__log.join(' | ')")"; }; sleep .25; done; done
[ $fail = 0 ] && echo "ok   16 switches"; exit $fail
