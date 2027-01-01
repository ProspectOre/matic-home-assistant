// Frame rate of the built map with every layer on, in whichever browser opens the page.
// Build first, then run:
// node scripts/measure_frame_rate.mjs [--points 1200000] [--seconds 10] [--tracking] [--quality auto] [--host 127.0.0.1] [--port 0]
// Open the printed address on the device under test; a phone needs
// --host 0.0.0.0 and this machine's address, or `adb reverse`. The page loads
// the built gallery, a deterministic dense scene and every layer, moves the
// camera for --seconds in the 3D view and in the top view, and posts back the
// intervals between animation frames. --tracking adds Ride along with 10 Hz
// poses passed through the map's interpolator. Each run prints one JSON line, also
// shown on the page. Contacts no HA, robot or external origin.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { hashSources, STAMP_FILE } from "./source_stamp.mjs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadDenseScene } from "./dense_gallery_scene.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: {
  points: { type: "string", default: "1200000" },
  seconds: { type: "string", default: "10" },
  tracking: { type: "boolean", default: false },
  quality: { type: "string", default: "auto" },
  host: { type: "string", default: "127.0.0.1" },
  port: { type: "string", default: "0" },
} });

for (const [name, max] of [["points", 1_500_000], ["seconds", 300]]) {
  const value = Number(values[name]);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`Invalid ${name}: ${values[name]}`);
}

if (!["auto", "maximum", "balanced", "efficient"].includes(values.quality)) throw new Error("Invalid quality");

// Runs in the page.
const measure = async (loadDenseScene, points, seconds, tracking, quality, PoseMotion) => {
  const report = document.querySelector("pre");
  // Reject broken fixtures and pages interrupted by background throttling.
  let failure = document.hidden ? "Start the benchmark in a visible tab" : "";
  addEventListener("error", event => { failure ||= event.message || "Page error"; });
  addEventListener("unhandledrejection", event => { failure ||= String(event.reason); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) failure ||= "Tab hidden during run"; });
  const tag = "matic-map-studio-gallery-v0-4-0";
  await customElements.whenDefined(tag);
  const gallery = document.createElement(tag);
  gallery.controls = false;
  document.body.append(gallery);
  const find = (scope, selector) => {
    const match = scope.querySelector(selector);
    if (match) return match;
    for (const element of scope.querySelectorAll("*")) {
      const nested = element.shadowRoot && find(element.shadowRoot, selector);
      if (nested) return nested;
    }
    return null;
  };
  const until = async (ready) => {
    const started = performance.now();
    while (!ready()) {
      if (failure || performance.now() - started > 60_000) throw new Error(failure || "Map did not load");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  // The gallery loads its own scenario when it first renders the map.
  await until(() => gallery.shadowRoot && find(gallery.shadowRoot, ".scene-canvas"));
  const canvas = find(gallery.shadowRoot, ".scene-canvas");
  const map = canvas.getRootNode().host;
  loadDenseScene(gallery, points);
  const state = gallery.getWorkspaceSnapshot();
  const { span, origin, metersPerCell } = state.resources.scene.value.metadata;
  // A point at fractions of the map's width and depth, in the map's metres.
  const at = (across, down) => [(across * span[0] + origin[0]) * metersPerCell, (down * span[1] + origin[1]) * metersPerCell];
  const ring = (across, down, width, depth) =>
    [at(across, down), at(across + width, down), at(across + width, down + depth), at(across, down + depth)];
  const cells = [];
  for (let column = 0; column < 12; column += 1) for (let row = 0; row < 8; row += 1) {
    const [x, y] = at(0.5 + column * 0.03, 0.5 + row * 0.04);
    cells.push({ x, y, dbm: -45 - column * 3 - row * 2, size: 0.5, samples: 3, updatedAt: 1_700_000_000 });
  }
  gallery.replaceWorkspaceState({ ...state, labelsVisible: true, quality,
    draftMapSessionKey: state.resources.entry.mapSessionKey,
    floorTypes: { status: "ready", carpet: [ring(0.1, 0.1, 0.25, 0.2), ring(0.15, 0.15, 0.05, 0.05)], vent: [ring(0.8, 0.1, 0.04, 0.03)] },
    wifiSignal: { status: "ready", surveying: false, cells, rooms: [] },
    trail: { id: "live", mapSessionKey: state.resources.entry?.mapSessionKey ?? "",
      segments: [Array.from({ length: 400 }, (_, index) => at(0.1 + index * 0.002, 0.5 + Math.sin(index / 20) * 0.3))] },
    resources: { ...state.resources,
      pose: { ...state.resources.pose, value: { ...state.resources.pose.value, position: at(0.5, 0.5), heading: 0.6 } },
      areas: { ...state.resources.areas, value: { ...state.resources.areas.value, zones: [
      { kind: "no_go", outline: ring(0.55, 0.1, 0.2, 0.15), holes: [ring(0.6, 0.15, 0.05, 0.05)], roomIds: [], areaIds: [] },
      { kind: "unknown", outline: ring(0.1, 0.6, 0.2, 0.2), holes: [], roomIds: [], areaIds: [] },
    ] } } } });
  const quantile = (list, probability) => Math.round(list[Math.ceil(list.length * probability) - 1] * 10) / 10;
  const views = {};
  const center = at(0.5, 0.5);
  // A 1.5 m radius circle at 45 cm/s. Only poses change between samples.
  const poseAt = (elapsed) => {
    const angle = elapsed * 0.3;
    return { ...state.resources.pose.value, observedAt: elapsed, heading: angle + Math.PI / 2,
      position: [center[0] + Math.cos(angle) * 1.5, center[1] + Math.sin(angle) * 1.5] };
  };
  for (const view of tracking ? ["three", "top", "ride"] : ["three", "top"]) {
    const ride = view === "ride";
    report.textContent = ride ? "Measuring Ride along…" : `Measuring the ${view === "three" ? "3D" : "top"} view…`;
    const current = gallery.getWorkspaceSnapshot();
    gallery.replaceWorkspaceState(ride ? { ...current, view: "three", followMode: "ride",
      resources: { ...current.resources, pose: { ...current.resources.pose, value: poseAt(0) } } } : { ...current, view });
    await until(() => map.rendererDiagnostics()?.sourcePoints === points && map.rendererDiagnostics().renderedPoints > 0);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const renderer = map.rendererController;
    const motion = ride ? new PoseMotion() : null;
    if (motion) renderer.setMotion(motion);
    const start = renderer.camera;
    let lastSample = -1;
    let previous = start;
    let cameraChanges = 0;
    const stamps = [];
    await new Promise((resolve) => {
      const began = performance.now();
      const tick = (time) => {
        stamps.push(time);
        const elapsed = (performance.now() - began) / 1000;
        const camera = renderer.camera;
        if (camera.targetX !== previous.targetX || camera.yaw !== previous.yaw) cameraChanges++;
        previous = camera;
        if (elapsed >= seconds) return resolve();
        if (motion) {
          // Keep the real scene and camera controller. Replacing the whole
          // gallery state at 10 Hz would clone the multi-megabyte map too.
          const sample = Math.floor(elapsed * 10);
          if (sample !== lastSample) motion.push(poseAt(sample / 10));
          lastSample = sample;
        } else {
          // Turn, pan and zoom together, as a hand on the map does.
          renderer.setCamera({ ...start, yaw: start.yaw + Math.sin(elapsed * 0.8) * 0.6,
            distance: start.distance * (1 - 0.35 * Math.sin(elapsed * 1.3) ** 2),
            targetX: start.targetX + Math.sin(elapsed * 0.7) * start.distance * 0.1 }, false);
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    if (motion) renderer.setMotion(null);
    if (failure) throw new Error(failure);
    if (!cameraChanges) throw new Error(`No camera movement in ${view}`);
    const intervals = stamps.slice(1).map((time, index) => time - stamps[index]).sort((left, right) => left - right);
    const { mode, sourcePoints, renderedPoints, detailScale } = map.rendererDiagnostics();
    const perSecond = count => Math.round(count / (stamps.at(-1) - stamps[0]) * 10000) / 10;
    views[view] = { frames: intervals.length, framesPerSecond: perSecond(intervals.length),
      cameraChangesPerSecond: perSecond(cameraChanges),
      intervalMs: { p50: quantile(intervals, 0.5), p95: quantile(intervals, 0.95),
        p99: quantile(intervals, 0.99), max: quantile(intervals, 1) },
      over25ms: intervals.filter(ms => ms > 25).length, over50ms: intervals.filter(ms => ms > 50).length,
      mode, sourcePoints, renderedPoints, detailScale };
  }
  const probe = document.createElement("canvas").getContext("webgl2");
  const result = { userAgent: navigator.userAgent,
    graphics: probe?.getParameter(probe.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? probe.RENDERER) ?? null,
    touch: matchMedia("(any-pointer: coarse)").matches, pixelRatio: devicePixelRatio,
    canvas: [canvas.clientWidth, canvas.clientHeight, canvas.width, canvas.height], points, seconds, quality, views };
  probe?.getExtension("WEBGL_lose_context")?.loseContext();
  report.textContent = JSON.stringify(result, null, 2);
  await fetch("/result", { method: "POST", body: JSON.stringify(result) });
};

const html = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Synthetic frame rate</title><link rel="icon" href="data:,"><style>html,body{height:100%;margin:0}pre{position:fixed;inset:auto 0 0 0;max-height:40%;overflow:auto;margin:0;padding:8px;background:#000c;color:#fff;font:12px monospace;z-index:1}</style><body><pre>Loading…</pre><script type="module">import "/map_studio_v4/index.js"; import { PoseMotion } from "/review.js"; await (${measure})(${loadDenseScene}, ${Number(values.points)}, ${Number(values.seconds)}, ${values.tracking}, ${JSON.stringify(values.quality)}, PoseMotion).catch(error => document.querySelector("pre").textContent = error.message);</script></body></html>`;
// Freeze a matching pair of builds before the browser starts. A rebuild
// between views must not change a chunk the camera loads on demand.
const review = join(root, "tests/browser/.generated/map-studio-v4-review");
const { inputs, sourceHash } = JSON.parse(await readFile(join(review, STAMP_FILE), "utf8"));
if (await hashSources(root, inputs) !== sourceHash) throw new Error("Build the current sources before measuring");
const files = new Map();
for (const [prefix, directory] of [["/map_studio_v4/", join(root, "custom_components/matic_robot/map_studio_v4")], ["/", review]]) {
  for (const path of (await readdir(directory, { recursive: true })).sort()) {
    if (path.endsWith(".js")) files.set(prefix + path.replaceAll("\\", "/"), await readFile(join(directory, path)));
  }
}
const digest = createHash("sha256");
for (const [path, bytes] of files) digest.update(path).update("\0").update(bytes).update("\0");
const bundleHash = digest.digest("hex");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const modified = Boolean(execFileSync("git", ["status", "--porcelain", "--", "frontend", "scripts/measure_frame_rate.mjs",
  "scripts/dense_gallery_scene.mjs"], { cwd: root, encoding: "utf8" }).trim());
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  response.setHeader("Cache-Control", "no-store");
  if (path === "/") return response.setHeader("Content-Type", "text/html; charset=utf-8").end(html);
  if (path === "/result" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    try {
      console.log(JSON.stringify({ ...JSON.parse(body), commit, modified, sourceHash, bundleHash }));
    } catch {
      return response.writeHead(400).end();
    }
    return response.writeHead(204).end();
  }
  if (files.has(path)) return response.setHeader("Content-Type", "text/javascript").end(files.get(path));
  response.writeHead(404).end();
});
server.listen(Number(values.port), values.host, () => {
  console.error(`Open http://${values.host === "0.0.0.0" ? "<this machine>" : values.host}:${server.address().port}/ on the device under test.`);
});
