// Effects use browser frame scheduling to admit optional UI after the map has
// rendered. Model each frame as a cancellable macrotask for Node tests.
let nextAnimationFrame = 0;
const animationFrames = new Map();
globalThis.requestAnimationFrame = (callback) => {
  const id = ++nextAnimationFrame;
  const handle = setImmediate(() => {
    animationFrames.delete(id);
    callback(Date.now());
  });
  animationFrames.set(id, handle);
  return id;
};
globalThis.cancelAnimationFrame = (id) => {
  const handle = animationFrames.get(id);
  if (handle !== undefined) clearImmediate(handle);
  animationFrames.delete(id);
};

export const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
export const entryFor = (overrides = {}) => ({
  entryId: "robot-a", sceneUrl: "/scene", historyUrl: "/history",
  areasUrl: "/areas", plansUrl: "/plans", wifiHeatmapUrl: null, floorTypesUrl: null,
  mapRevision: 10, mapSceneEpoch: "epoch-a", mapFloorCoherent: true,
  mapSessionVerified: true, mapSessionKey: "session-a", selectedFloorOrdinal: 1,
  mapFloorOrdinal: 1, mapComplete: true, mapTruncated: false, historyFloorCount: 1,
  health: "ready", ...overrides,
});
export const sceneResponse = (label) => ({ floorCoherent: true, revision: 10, scene: { revision: 10, label } });
