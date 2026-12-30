# Sourced by drivers. js <expr>, click <name>, hover <name>, waitfor <expr> <value>, check <what> <got> <want>, shot <file>
fail=0
WP="file://$T/wallpaper-dark.png"
FIND='const find=(a,n)=>{ if(!a) return null; if(a.name===n) return a; for(const c of a.get_children()){const r=find(c,n); if(r) return r;} return null; }; const F=n=>find(global.stage,n); const all=(a,n,o=[])=>{ if(a.name===n&&a.mapped) o.push(a); a.get_children().forEach(c=>all(c,n,o)); return o; }; const R=a=>{const [x,y]=a.get_transformed_position(); const [w,h]=a.get_transformed_size(); return [x,y,w,h].map(Math.round);}; const mid=n=>{const a=F(n); if(!a||!a.mapped) return ""; const [x,y,w,h]=R(a); return Math.round(x+w/2)+" "+Math.round(y+h/2);};'
js() { ev "(function(){ $FIND return String($1); })()" | sed -E "s/^\((true|false), ['\"]\"?(.*)\"?['\"]\)$/\2/; s/\"$//"; }
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fail=1; fi; }
waitfor() { for i in $(seq 30); do [ "$(js "$1")" = "$2" ] && break; sleep 0.1; done; js "$1"; }
hover() { local p; p=$(js "mid('$1')"); [ -n "$p" ] || { echo "FAIL no actor $1"; fail=1; return; }; xdotool mousemove $p; }
click() { hover "$1"; sleep 0.12; xdotool click 1; }
shot() { scrot -o "$OUT/$1.png"; }
# every glyph sits in the middle of its disc
discs() { js "(()=>{let bad=[],n=0; for(const d of all(global.stage,'sp-disc')){const g=find(d,'sp-glyph'); if(!g) continue; n++; const a=R(d),b=R(g); const dx=a[0]+a[2]/2-b[0]-b[2]/2, dy=a[1]+a[3]/2-b[1]-b[3]/2; if(Math.abs(dx)>1||Math.abs(dy)>1) bad.push(dx+','+dy);} return n+' discs, off: '+(bad.join(' ')||'none');})()"; }
# The wallpaper itself (there is no session manager here for cinnamon-settings-daemon to draw it).
ev "(()=>{ const w=new imports.gi.St.Widget({width:1920,height:1080,style:'background-image: url(\"$WP\"); background-size: cover;'}); global.bottom_window_group.add_child(w); })()" >/dev/null
P='global.__smoothProController._panels'; B='global.__smoothProController._bar'
cur() { js "($P._cur||{}).name||''"; }
crashed() { ! ev "1+1" | grep -q true; }
