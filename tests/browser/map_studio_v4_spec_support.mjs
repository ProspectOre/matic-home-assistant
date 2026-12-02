import { build } from "esbuild";
import { GALLERY_TAG, loadGallery as mountGallery, settleWorkspace, snapshot } from "./map_studio_v4_gallery.mjs";
import { manifestBytes, pageBytes, pageId } from "./scene_manifest_fixture.mjs";

export { GALLERY_TAG, snapshot };

export async function loadGallery(page, options = {}) {
  // Keep narrow as a fixture state, not a viewport override.
  return mountGallery(page, { ...options, viewport: null });
}

export function syntheticScene(roomName, pointX) {
  const metadata = Buffer.from(JSON.stringify({
    meters_per_cell: 0.015,
    span_cells: [100, 80],
    origin_cells: [10, 10],
    sample_step: 1,
    rooms: [{
      name: roomName,
      boundary: [[0, 0], [6, 0], [6, 5], [0, 5]],
      center: [3, 2.5],
    }],
  }));
  const scene = Buffer.alloc(24 + metadata.length + 8);
  scene.write("MATIC3D\0", 0, "binary");
  scene.writeUInt16LE(1, 8);
  scene.writeUInt16LE(8, 10);
  scene.writeUInt32LE(metadata.length, 12);
  scene.writeUInt32LE(1, 16);
  scene.writeUInt32LE(0, 20);
  metadata.copy(scene, 24);
  scene.writeUInt16LE(pointX, 24 + metadata.length);
  scene.writeUInt16LE(12, 26 + metadata.length);
  scene[28 + metadata.length] = 1;
  scene[29 + metadata.length] = 30;
  scene[30 + metadata.length] = 80;
  scene[31 + metadata.length] = 120;
  return scene;
}

// syntheticScene as a live manifest: its point on its own page, beside a page
// both scenes share.
export function syntheticManifest(roomName, pointX) {
  const metadata = Buffer.from(JSON.stringify({
    meters_per_cell: 0.015,
    span_cells: [100, 80],
    origin_cells: [10, 10],
    sample_step: 1,
    rooms: [{
      name: roomName,
      boundary: [[0, 0], [6, 0], [6, 5], [0, 5]],
      center: [3, 2.5],
    }],
  }));
  const [cellX, cellY] = [pointX + 10, 22];
  const point = { x: Math.floor(cellX / 32), y: 0, id: pageId(cellX), floor: 1,
    points: [[cellX % 32, cellY, 1, 30, 80, 120]] };
  const shared = { x: 1, y: 1, id: pageId(1), floor: 1, points: [[5, 5, 0, 60, 60, 60]] };
  const pages = [point, shared];
  return { manifest: manifestBytes(metadata, pages), pages: new Map(pages.map((page) => [page.id, pageBytes(page)])) };
}

export async function loadEffectHarness(page) {
  const bundle = await build({
    stdin: {
    contents: 'export { EffectController } from "./frontend/map-studio-v4/effects"; export { LayerHistoryController, layerDepth } from "./frontend/map-studio-v4/layer-history"; export { WorkspaceStore, captureCoordinateEdit, canEditCoordinates, canReadFloorResources, draftForPlan } from "./frontend/map-studio-v4/state"; export { selectPrimaryAction } from "./frontend/map-studio-v4/workflow-actions"; export { createGalleryState, withGalleryRoomPreview } from "./frontend/map-studio-v4-review/gallery-state";',
    resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/plan-recovery-test.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}

// Home Assistant's websocket as the workspace transport uses it: a ready
// snapshot, and the robot's pose pushed to each subscription that asks for it.
// `send` changes the pose and pushes it; `stream` repeats it like a robot that
// keeps reporting.
export async function installRobotPoses(page) {
  await page.addInitScript(() => {
    const subscribers = new Set();
    const robot = window.__robotPoses = {
      opened: 0,
      closed: 0,
      timer: null,
      pose: {
        position: [10, 12], heading: null, scene_revision: null, scene_epoch: null,
        map_floor_coherent: true, map_session_key: "a".repeat(64), pose_age_seconds: 0,
      },
      send(changes = {}) {
        Object.assign(robot.pose, changes);
        const pose = { ...robot.pose, source: robot.pose.position ? "exact_pose" : "current_area" };
        for (const callback of subscribers) callback({ type: "pose", pose });
      },
      stream(on) {
        clearInterval(robot.timer);
        robot.timer = on ? setInterval(() => robot.send(), 500) : null;
      },
      sequence: 0,
      revisions: {},
      // The invalidation the server sends when the map changes.
      announceScene(revision) {
        robot.sequence += 1;
        robot.revisions = { workspace: robot.sequence, scene: revision };
        const invalidation = { epoch: "epoch", sequence: robot.sequence, coherence_generation: 1,
          revisions: robot.revisions, resources: ["scene"] };
        for (const callback of subscribers) callback({ type: "invalidate", invalidation });
      },
      connection: {
        subscribeMessage: async (callback, message) => {
          if (!message.poses) return () => {};
          robot.opened += 1;
          subscribers.add(callback);
          queueMicrotask(() => robot.send());
          return () => { robot.closed += 1; subscribers.delete(callback); };
        },
        sendMessagePromise: async (message) => message.type !== "matic_robot/workspace_snapshot" ? { value: null } : {
          schema: 1, capabilities: { snapshot: 1 }, epoch: "epoch", sequence: robot.sequence,
          coherence_generation: 1, revisions: robot.revisions, entry_id: message.entry_id,
          identity: { entry_id: message.entry_id, floor_mission_id: 1, floor_verified: true },
          status: { state: "ready", reason: null, retryable: false },
          payload: { available: true, entry: null },
        },
      },
    };
  });
}

// Synthetic PointerEvents are not "active pointers", so the capture calls the
// shell and gesture controller make throw NotFoundError and abort the handler
// half-way.
export async function shimPointerCapture(page) {
  await page.addInitScript(() => {
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
  });
}

// Detent changes animate block-size; a drag that starts mid-animation reads
// the wrong start height. Wait until the sheet has held one height for a few
// frames before measuring or dragging again.
export const settleSheet = (gallery) => gallery.locator(".mobile-sheet").evaluate((element) => new Promise((resolve) => {
  let last = -1;
  let stable = 0;
  const tick = () => {
    const height = element.getBoundingClientRect().height;
    stable = Math.abs(height - last) < 0.5 ? stable + 1 : 0;
    last = height;
    if (stable >= 4) resolve(height);
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));

export const sheetSeam = (gallery) => gallery.locator(".scene-window").evaluate((element) => {
  const bounds = element.getBoundingClientRect();
  const sheet = element.getRootNode().host.getRootNode().querySelector(".mobile-sheet")?.getBoundingClientRect();
  return sheet ? Math.abs(bounds.bottom - sheet.top) : Number.POSITIVE_INFINITY;
});

// A slow drag: 12px every 40ms (0.3 px/ms, under the 0.5 px/ms flick
// threshold) ending on a repeated point so the release velocity is zero.
export function slowDrag(dy, x = 160, y = 20) {
  const steps = Math.ceil(Math.abs(dy) / 12);
  const points = [[x, y]];
  for (let index = 1; index <= steps; index += 1) points.push([x, y + (dy * index) / steps]);
  points.push([x, y + dy]);
  return points;
}

// Axe serious and critical findings are
// zero at every width, and aria-label sits only on a role that takes a name
// (MS-AXE-01; axe files a named generic that has content under "incomplete").
// Run's list is named by its heading: "Next run", "In this plan" or "After this run".
export const runList = (gallery) => gallery.getByRole("list", { name: /^(Next run|In this plan|After this run)$/ });

// Create a plan is the picker's filled button only when it lists no plans.
export async function openEmptyPicker(gallery) {
  await gallery.evaluate((element) => element.setScenario("plans"));
  await settleWorkspace(gallery);
  await gallery.evaluate((element) => {
    const state = element.getWorkspaceSnapshot();
    element.replaceWorkspaceState({ ...state, resources: { ...state.resources, plans: { ...state.resources.plans,
      value: { ...state.resources.plans.value, plans: [], selectedPlan: null } } } });
  });
  await settleWorkspace(gallery);
}

export const axeFindings = (results) => results.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.flat().join(" >> ")).join(" | ")}`);
