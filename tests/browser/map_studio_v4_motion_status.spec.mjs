import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const module = await build({
  entryPoints: ["frontend/map-studio-v4/motion-status.ts"],
  bundle: true, format: "esm", write: false,
});

test("command recovery rejects a read superseded before its result @safety", async ({ page }) => {
  await page.route("**/motion-status-harness.js", route => route.fulfill({
    contentType: "text/javascript", body: module.outputFiles[0].text,
  }));
  await page.goto("/");
  const results = await page.evaluate(async () => {
    const { askRobot } = await import("/motion-status-harness.js");
    const results = {};
    for (const change of ["none", "disposed", "entry", "user", "peer", "generation", "unknown", "unreachable", "working", "resumed"]) {
      const entryId = "robot-a", sent = Date.now() - 25_000;
      let projection = { entryKey: entryId, userKey: "one", activity: change === "working" ? "paused" : change === "resumed" ? "cleaning" : "docked" };
      let fence = [sent, 1, "robot-a/one"];
      let disposed = false, releases = 0, request;
      const replies = [];
      const store = { value: {
        pageActive: true, command: "failed", generation: 1, unconfirmedStart: true, selection: { entryId }, coherence: "current",
        host: { administrator: true, connected: true, robotConnected: true },
        resources: { catalog: { status: "ready" } },
      }, dispatch: reply => replies.push(reply) };
      const motion = { motionFence: () => fence, releaseMotionFence: () => {
        releases++;
        store.value.unconfirmedStart = false;
      } };
      await askRobot(store, motion, () => projection, async path => {
        request = path;
        if (change === "disposed") disposed = true;
        if (change === "entry") {
          store.value.selection = { entryId: "robot-b" };
          projection = { ...projection, entryKey: "robot-b" };
        }
        if (change === "user") projection = { ...projection, userKey: "two" };
        if (change === "generation") store.value.generation++;
        if (change === "peer") fence = [Date.now(), 1, fence[2]];
        if (change === "unreachable") throw Error("robot offline");
        if (change === "working" || change === "resumed") return { quiet: false, working: "paused" };
        return { quiet: change !== "unknown" };
      }, () => disposed);
      results[change] = { request, releases, idle: replies.some(reply => reply.command === "idle") };
    }
    return results;
  });
  for (const [change, result] of Object.entries(results)) {
    expect(result, change).toEqual({
      request: "/api/matic_robot/motion_status/robot-a",
      releases: ["none", "generation", "working"].includes(change) ? 1 : 0,
      idle: ["none", "generation", "working"].includes(change),
    });
  }
});
