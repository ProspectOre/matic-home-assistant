"""Print what the failed tests' traces hold (scratch)."""
import glob, json, re, subprocess, sys, tempfile
for zip_ in sorted(glob.glob("test-results/*/trace.zip")):
    print("=====", zip_)
    d = tempfile.mkdtemp(); subprocess.run(["unzip", "-qo", zip_, "-d", d], check=True)
    for f in glob.glob(zip_.replace("trace.zip", "error-context.md")):
        t = open(f).read(); i = t.find("# Page snapshot"); print(t[i:i + 5000])
    for f in sorted(glob.glob(d + "/test.trace")):
        for l in open(f):
            e = json.loads(l)
            if e["type"] == "error": print("ERR", re.sub(r"\x1b\[\d+m", "", e["message"])[:700])
    for f in sorted(glob.glob(d + "/*-trace.trace")):
        for l in open(f):
            e = json.loads(l)
            if e["type"] == "console" and e.get("messageType") in ("error", "warning"): print("CONSOLE", e.get("time"), e["text"][:400])
            if e["type"] == "event" and e.get("method") == "pageError": print("PAGEERROR", e.get("time"), json.dumps(e["params"])[:500])
    for f in sorted(glob.glob(d + "/*-trace.network")):
        for l in open(f):
            s = json.loads(l).get("snapshot", {}); r = s.get("response", {})
            if "cancelled" not in str(r.get("_failureText")) and r.get("status", 0) in (-1, 0) or r.get("status", 0) >= 400 or r.get("_failureText"):
                print("NET", s.get("startedDateTime"), r.get("status"), r.get("_failureText"), s["request"]["method"], s["request"]["url"][:160])
