import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { entryFor, flush } from "./workspace-test-environment.mjs";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { WorkspaceStore } from "./state";
      export { ResourceRequests } from "./resource-requests";
      export { QueuePollingController } from "./queue-polling";
    `,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { WorkspaceStore, ResourceRequests, QueuePollingController } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

async function fixture(t, next) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const store = new WorkspaceStore();
  const entry = entryFor({ queueUrl: "/queue" });
  store.replace({ ...store.value, activity: "cleaning", currentArea: "Kitchen",
    host: { ...store.value.host, connected: true, administrator: true, robotConnected: true },
    floor: { ...store.value.floor, readOnly: false },
    selection: { ...store.value.selection, entryId: entry.entryId, floorId: "current" },
    resources: { ...store.value.resources, entry },
  });
  const reads = [];
  const controller = new QueuePollingController({
    store, requests: new ResourceRequests(), disposed: () => false, accessDenied: () => false,
    backend: { queue: async (_url, signal) => {
      reads.push(signal);
      return next(reads.length, { entryId: entry.entryId, runId: null, source: "current_room",
        currentRoomId: "room-a", observedAt: Date.now() / 1000 });
    } },
  });
  const unsubscribe = store.subscribe(state => controller.observe(state));
  t.after(() => { unsubscribe(); controller.dispose(); });
  controller.observe(store.value);
  await flush();
  return { reads, store, tick: async ms => { t.mock.timers.tick(ms); await flush(); } };
}

test("only a repeated read-only room waits longer for another queue read", async t => {
  const { reads, store, tick } = await fixture(t, (_, room) => room);
  await tick(2_000);
  assert.equal(reads.length, 2);
  await tick(3_999);
  assert.equal(reads.length, 2);
  await tick(1);
  assert.equal(reads.length, 3);
  store.replace({ ...store.value, currentArea: "Office" });
  await flush();
  assert.equal(reads.length, 4);
  await tick(2_000);
  assert.equal(reads.length, 5);
  store.replace({ ...store.value, pageActive: false });
  await tick(20_000);
  assert.equal(reads.length, 5);
});

test("recovering an editable queue, a failed read, or a managed run keeps the short interval", async t => {
  const { reads, tick } = await fixture(t, (n, room) => {
    if (n === 3) throw new Error("offline");
    if (n <= 2) return { ...room, runId: "plan" };
    return { ...room, source: "robot", revision: "confirmed" };
  });
  for (let n = 2; n <= 7; n++) {
    await tick(2_000);
    assert.equal(reads.length, n);
  }
});

test("a retired read cannot leave a timer behind on resume or keep stale data alive", async t => {
  const late = Promise.withResolvers();
  const { reads, store, tick } = await fixture(t, (n, room) => {
    if (n === 1) return late.promise;
    return n === 4 ? new Promise(() => {}) : room;
  });
  store.replace({ ...store.value, pageActive: false });
  assert.equal(reads[0].aborted, true);
  store.replace({ ...store.value, pageActive: true });
  await flush();
  await tick(2_000);
  late.resolve(null);
  await flush();
  await tick(2_000);
  assert.equal(reads.length, 3);
  await tick(2_000);
  assert.equal(reads.length, 4);
  await tick(11_000);
  assert.equal(store.value.resources.queue.problem, "queue-outdated");
  assert.equal(store.value.resources.queue.value, null);
});
