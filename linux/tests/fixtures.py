"""Fill a throwaway HOME with made-up usage data, recent files and an album cover (tests only)."""
import json, os, sys, time
from datetime import datetime, timezone
from PIL import Image, ImageDraw
H = sys.argv[1]
now = time.time()
iso = lambda s: datetime.fromtimestamp(now + s, timezone.utc).isoformat().replace("+00:00", "Z")
def put(path, text, mode=0o644):
    path = os.path.join(H, path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)
    os.chmod(path, mode)
put(".claude.json", json.dumps({"oauthAccount": {"accountUuid": "test"}, "cachedUsageUtilization": {
    "accountUuid": "test", "fetchedAtMs": int((now - 59 * 60) * 1000), "utilization": {
        "five_hour": {"utilization": 20, "resets_at": iso(5070)}, "seven_day": {"utilization": 48, "resets_at": iso(100900)}}}}))
put(".codex/sessions/2026/12/30/rollout-1.jsonl", json.dumps({"payload": {"rate_limits": {
    "primary": {"used_percent": 0, "window_minutes": 300, "resets_in_seconds": 7700},
    "secondary": {"used_percent": 0, "window_minutes": 10080, "resets_in_seconds": 594900}}}}) + "\n")
b = lambda w, f, s: {"window": w, "remaining_fraction": f, **({"reset_time": iso(s)} if s else {})}
put("bin/agy", "#!/bin/sh\ncat <<'J'\n" + json.dumps({"command": {"name": "usage", "data": {"groups": [
    {"name": "Gemini Models", "buckets": [b("5h", 1, 17990), b("weekly", .98, 482500)]},
    {"name": "Claude and GPT models", "buckets": [b("5h", 1, 0), b("weekly", .51, 79830)]}]}}}) + "\nJ\n", 0o755)
names = ["unnamed.png", "Cap 2026-12-27 at 23.18.12.mp4", "setup.ps1", "Cap 2026-12-27 at 10.47.10.mp4", "Cap 2026-12-27 at 10.03.51.mp4", "bao-cao.pdf"]
types = {"png": "image/png", "mp4": "video/mp4", "ps1": "text/plain", "pdf": "application/pdf"}
put(".local/share/recently-used.xbel", '<?xml version="1.0"?><xbel version="1.0" xmlns:mime="http://www.freedesktop.org/standards/shared-mime-info">' + "".join(
    f'<bookmark href="file:///tmp/{n.replace(" ", "%20")}" modified="{iso(-60 * i)}"><info><metadata><mime:mime-type type="{types[n.rsplit(".", 1)[1]]}"/></metadata></info></bookmark>'
    for i, n in enumerate(names)) + "</xbel>")
im = Image.new("RGB", (300, 300), (238, 226, 205))
d = ImageDraw.Draw(im)
d.ellipse((90, 40, 210, 170), fill=(196, 140, 84)); d.rectangle((60, 170, 240, 230), fill=(214, 170, 110)); d.rectangle((40, 245, 260, 270), fill=(150, 60, 50))
im.save(os.path.join(H, "cover.png"))
