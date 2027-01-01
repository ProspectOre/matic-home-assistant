import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export { HassAdapter } from "./hass-adapter";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)), loader: "ts",
  }, bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { HassAdapter } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const user = { id: "admin", is_admin: true };
const vacuum = (entryId) => ({ state: "docked", attributes: { matic_entry_id: entryId, friendly_name: entryId } });
const one = { "vacuum.a": vacuum("a") }, two = { ...one, "vacuum.b": vacuum("b") };
const listed = { "vacuum.a": { platform: "matic_robot" }, "vacuum.b": { platform: "matic_robot" } };
const hass = (states, entities = listed, more = {}) => ({ user, states, entities, ...more });

test("a listed robot without a state keeps its last data with both connections marked down", () => {
  const adapter = new HassAdapter();
  const before = adapter.project(hass(one), undefined);
  assert.equal(before.host.connected, true);
  const starting = adapter.project(hass({}), undefined);
  assert.deepEqual(starting, { ...before, host: { ...before.host, connected: false, robotConnected: false } });
  assert.equal(adapter.project(hass({}), undefined), starting);
  assert.deepEqual(adapter.project(hass(one), undefined), before);
});

test("a placeholder keeps its identity while new or renamed vacuums join the picker", () => {
  const adapter = new HassAdapter();
  adapter.project(hass(one), undefined);
  const partial = { "vacuum.a": { state: "unavailable", attributes: {} }, "vacuum.b": vacuum("b") };
  const waiting = adapter.project(hass(partial), undefined);
  assert.equal(waiting.entryKey, "a");
  assert.equal(waiting.host.robotConnected, false);
  assert.equal(waiting.host.robotCount, 2);
  assert.deepEqual(waiting.robots.map(r => r.entryId).sort(), ["a", "b"]);
  const back = adapter.project(hass({ ...partial, "vacuum.renamed": vacuum("a") }), undefined, "a");
  assert.equal(back.vacuumEntityId, "vacuum.renamed");
  assert.equal(back.host.robotConnected, true);
  assert.equal(back.host.robotCount, 2);
});

test("another robot that is back first does not take the page over", () => {
  const adapter = new HassAdapter();
  assert.equal(adapter.project(hass(two), undefined).entryKey, "a");
  const starting = adapter.project(hass({ "vacuum.b": two["vacuum.b"] }), undefined);
  assert.deepEqual([starting.entryKey, starting.host.connected], ["a", false]);
  // The dashboard card asks for its robot by its entity meanwhile.
  assert.equal(adapter.project(hass({ "vacuum.b": two["vacuum.b"] }), undefined, "vacuum.a"), starting);
  // Somebody can still choose the robot that is back.
  const chosen = adapter.project(hass({ "vacuum.b": two["vacuum.b"] }), undefined, "b");
  assert.deepEqual([chosen.entryKey, chosen.host.connected], ["b", true]);
});

test("a removed robot, another user and another integration's vacuum are not waited for", () => {
  const project = (after) => {
    const adapter = new HassAdapter();
    adapter.project(hass(one), undefined);
    const { host, entryKey } = adapter.project(after, undefined);
    return [host.connected, host.robotCount, entryKey];
  };
  assert.deepEqual(project(hass({}, {})), [true, 0, null]);
  assert.deepEqual(project(hass({}, { "vacuum.other": { platform: "other" }, "sensor.a": { platform: "matic_robot" } })), [true, 0, null]);
  assert.deepEqual(project(hass({}, listed, { user: { id: "guest", is_admin: false } })), [false, 0, null]);
});
