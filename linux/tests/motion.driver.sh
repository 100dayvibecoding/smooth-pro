# Motion against the video: open = fade at the final place; switch = one glass, fixed floor; close = quick fade.
. "$T/lib.sh"
ev "$(cat <<'J'
global.__trace=[]; global.__t0=0;
global.__rec=()=>{ const c=global.__smoothProController._panels; const rs=[...c._recs]; global.__trace.push([Math.round((imports.gi.GLib.get_monotonic_time()-global.__t0)/1000), rs.length, ...(rs[0]?[Math.round(rs[0].glass.shape.x),Math.round(rs[0].glass.shape.y+rs[0].glass.shape.h),Math.round(rs[0].glass.shape.w),Math.round(rs[0].glass.shape.h),rs[0].glass.actor.opacity]:[])]); };
global.__run=(fn,ms)=>{ global.__trace=[]; global.__t0=imports.gi.GLib.get_monotonic_time(); fn(); global.__rec(); const id=global.stage.connect('after-paint',()=>global.__rec()); imports.gi.GLib.timeout_add(0,ms,()=>{global.stage.disconnect(id); return false;}); };
J
)" >/dev/null
sleep 2.5
run() { js "(()=>{global.__run(()=>{$1},$2);return 1})()" >/dev/null; sleep 1.2; js "JSON.stringify(global.__trace)" > "$OUT/$3.json"; }
C=global.__smoothProController
run "$C._openPanel('cpu')" 700 open
run "$C._openPanel('home')" 900 switch
run "$P.close()" 400 close
python3 - "$OUT" <<'PY'
import json, sys
o = sys.argv[1]; bad = 0
def chk(what, ok, info):
    global bad
    print(("ok   " if ok else "FAIL ") + what + f" ({info})"); bad |= not ok
L = lambda n: json.loads(open(f"{o}/{n}.json").read().replace("\\", ""))
a = [r for r in L("open") if len(r) > 2]
chk("open: rect is final from the first frame", len({tuple(r[2:6]) for r in a}) == 1, a[0][2:6])
t = next(r[0] for r in a if r[6] == 255); chk("open: solid within 200 ms", t <= 200, f"{t} ms")
s = [r for r in L("switch") if len(r) > 2]
chk("switch: never two glasses", all(r[1] == 1 for r in s), len(s))
chk("switch: floor fixed", len({r[3] for r in s}) == 1, {r[3] for r in s})
chk("switch: glass stays solid", all(r[6] == 255 for r in s), "opacity")
end = s[-1]; t = next(r[0] for r in s if abs(r[2] - end[2]) < 4 and abs(r[4] - end[4]) < 4); chk("switch: arrives in 100-420 ms", 100 <= t <= 420, f"{t} ms, {len(s)} frames")
c = L("close"); w = {tuple(r[2:6]) for r in c if len(r) > 2}
chk("close: does not move", len(w) == 1, w); t = next(r[0] for r in c if r[1] == 0); chk("close: gone within 180 ms", t <= 180, f"{t} ms")
sys.exit(bad)
PY
[ $? = 0 ] || fail=1
exit $fail
