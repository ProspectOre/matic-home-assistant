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

test("a robot Home Assistant lists without a state stays as it was, not connected", () => {
  const adapter = new HassAdapter();
  const before = adapter.project(hass(one), undefined);
  assert.equal(before.host.connected, true);
  const starting = adapter.project(hass({}), undefined);
  assert.deepEqual(starting, { ...before, host: { ...before.host, connected: false } });
  assert.equal(adapter.project(hass({}), undefined), starting);
  assert.deepEqual(adapter.project(hass(one), undefined), before);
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
