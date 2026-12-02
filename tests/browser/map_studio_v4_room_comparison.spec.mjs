import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("room comparison reports only evidence-backed room changes", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { compareRooms } from "./frontend/map-studio-v4/room-comparison";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/room-comparison.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { compareRooms } = await import("/room-comparison.js");
    const coverage = { status: "verified", originCells: [0, 0], spanCells: [4, 4], metersPerCell: 0.01, diffEligible: true };
    const scene = (rooms, frameCoverage = coverage, roomInventoryComplete = true) => ({ metadata: {
      origin: [0, 0], span: [4, 4], metersPerCell: 0.01, rooms, coverage: frameCoverage, roomIdentityAvailable: true, roomInventoryComplete,
    } });
    const room = (id, boundary) => ({ id, name: id, boundary, identityVerified: true });
    const square = [[0, 0], [2, 0], [2, 2], [0, 2]];
    const larger = [[0, 0], [3, 0], [3, 2], [0, 2]];
    const mask = new Uint8Array([255, 255]);
    const compare = (before, after, firstMask = mask, secondMask = mask, registered = true) =>
      compareRooms(scene(before), scene(after), firstMask, secondMask, registered);
    return {
      unchanged: compare([room("kitchen", square)], [room("kitchen", square)]),
      changed: compare([room("kitchen", square)], [room("kitchen", larger)]),
      added: compare([], [room("kitchen", square)]),
      removed: compare([room("kitchen", square)], []),
      omittedAfter: compareRooms(scene([room("kitchen", square)]), scene([], coverage, false), mask, mask, true),
      omittedBefore: compareRooms(scene([], coverage, false), scene([room("kitchen", square)]), mask, mask, true),
      crossFloor: compare([room("kitchen", square)], [room("kitchen", square)], mask, mask, false),
      transformMismatch: compareRooms(scene([room("kitchen", square)]),
        scene([room("kitchen", square)], { ...coverage, metersPerCell: 0.02 }), mask, mask, true),
      truncated: compare([room("kitchen", square)], [room("kitchen", square)], null, null),
      corruptCoverage: compare([room("kitchen", square)], [room("kitchen", square)], null, mask),
      unobserved: compare([room("kitchen", square)], [room("kitchen", square)], new Uint8Array([0, 0]), mask),
      unverifiedIdentity: compare([room("kitchen", square)], [{ ...room("kitchen", square), identityVerified: false }]),
    };
  });
  const rowStatus = (value) => value.rooms[0]?.status;
  expect(rowStatus(result.unchanged)).toBe("unchanged");
  expect(rowStatus(result.changed)).toBe("changed");
  expect(rowStatus(result.added)).toBe("added");
  expect(rowStatus(result.removed)).toBe("removed");
  expect(rowStatus(result.omittedAfter)).toBe("unknown");
  expect(rowStatus(result.omittedBefore)).toBe("unknown");
  expect(rowStatus(result.crossFloor)).toBe("unknown");
  expect(rowStatus(result.transformMismatch)).toBe("unknown");
  expect(rowStatus(result.truncated)).toBe("unknown");
  expect(rowStatus(result.corruptCoverage)).toBe("unknown");
  expect(rowStatus(result.unobserved)).toBe("unknown");
  expect(rowStatus(result.unverifiedIdentity)).toBe("unknown");
});
