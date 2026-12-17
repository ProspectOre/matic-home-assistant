import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { accessibilityReadout, cellHash, cellIds, findCell, startStaging } from "../../scripts/walkthrough.mjs";

// The owner walkthrough stage: one URL hash
// puts the real shell gallery into a matrix cell's state, size and setup.
const STAGE = "/map-studio-v4-stage";
const FRAME = "/map-studio-v4-stage-frame";
const GALLERY = "matic-map-studio-gallery-v0-4-0";

async function openFrame(page, hash) {
  await page.goto("about:blank");
  await page.goto(`${FRAME}#${hash}`);
  await page.locator("html[data-stage-ready]").waitFor({ state: "attached" });
}

const snapshot = (target) => target.locator(GALLERY).evaluate((gallery) => gallery.getWorkspaceSnapshot());

const stageFrame = async (page) => {
  const frame = page.frameLocator("iframe");
  await frame.locator("html[data-stage-ready]").waitFor({ state: "attached" });
  return frame;
};

test("readouts include the plan heading actions through display:contents", async ({ page }) => {
  await openFrame(page, "steps=plan-saved-intelligent");
  await expect(page.getByRole("button", { name: "Edit Daily clean", exact: true })).toBeVisible();
  expect(await accessibilityReadout(page)).toContain('button "Edit Daily clean"');
  await page.goto("about:blank");
  await openFrame(page, "steps=plan-edit-areas");
  await expect(page.getByRole("button", { name: "More actions", exact: true })).toBeVisible();
  expect(await accessibilityReadout(page)).toContain('button "More actions"');
});

test("a shared-progress reset fits a short zoomed viewport and keeps actions reachable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await openFrame(page, "steps=plan-cadence-shared:confirmResetCadence");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(256);
  for (const button of await dialog.getByRole("button").all()) {
    await button.focus();
    await button.scrollIntoViewIfNeeded();
    const action = await button.boundingBox();
    expect(action.y).toBeGreaterThanOrEqual(box.y);
    expect(action.y + action.height).toBeLessThanOrEqual(box.y + box.height);
  }
});

for (const [width, height] of [[390, 844], [1024, 768], [1440, 900]]) {
  test(`plan item names wrap and hidden reasons stay inside the page at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openFrame(page, "steps=plan-edit-area-stale");
    const last = page.getByRole("button", { name: "Move Old rug later", exact: true });
    await expect(last).toHaveAccessibleDescription("Old rug is already last");
    expect(await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }))).toEqual({ width, height });
    await page.goto("about:blank");
    await openFrame(page, "steps=plan-edit-areas");
    const name = page.getByRole("button", { name: /^Settings for Under the dining table/ }).getByText("Under the dining table", { exact: true });
    await expect(name).toBeVisible();
    const bounds = await name.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = element.getBoundingClientRect();
      return { text: [...range.getClientRects()].map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })), box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom } };
    });
    for (const text of bounds.text) {
      expect(text.left).toBeGreaterThanOrEqual(bounds.box.left - 1);
      expect(text.right).toBeLessThanOrEqual(bounds.box.right + 1);
      expect(text.top).toBeGreaterThanOrEqual(bounds.box.top - 1);
      expect(text.bottom).toBeLessThanOrEqual(bounds.box.bottom + 1);
    }
  });
}

test("the Wi-Fi walkthrough can hide and restore its surveyed readings", async ({ page }) => {
  await openFrame(page, "steps=wifi-survey");
  expect((await snapshot(page)).wifiSignal.rooms.map(({ name }) => name)).toEqual(["Kitchen"]);
  const legend = page.locator(".wifi-legend");
  await expect(legend).toBeVisible();
  const summaries = legend.locator("details").first();
  await summaries.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(summaries).toHaveJSProperty("open", true);
  await expect(summaries.getByText("Kitchen", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Map options", exact: true }).click();
  const wifi = page.locator("[data-layer-control=wifi]");
  await wifi.click();
  await expect(legend).toHaveCount(0);
  await wifi.click();
  await expect(legend).toBeVisible();
  expect((await snapshot(page)).wifiSignal.cells).toHaveLength(2);
});

test("a staged frame lands in its step's scenario and dialog", async ({ page }) => {
  await openFrame(page, "steps=plans,plan-saved-intelligent:confirmDeletePlan&step=2");
  const state = await snapshot(page);
  expect(state.workflow).toBe("plan");
  expect(state.dialog).toBe("confirmDeletePlan");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-stage-error");
});

// A frame that still fetched after it said ready had those requests cancelled
// by whatever left it next, which on Linux WebKit sometimes killed the
// network process and failed the next load.
test("a ready frame has every panel chunk and nothing still loading", async ({ page }) => {
  const requested = new Set();
  const loading = new Set();
  page.on("request", (request) => {
    requested.add(new URL(request.url()).pathname);
    loading.add(request);
  });
  page.on("requestfinished", (request) => loading.delete(request));
  page.on("requestfailed", (request) => loading.delete(request));
  await openFrame(page, "steps=ready");
  expect([...loading].map((request) => request.url())).toEqual([]);
  const chunks = readdirSync(fileURLToPath(new URL("../../custom_components/matic_robot/map_studio_v4/chunks", import.meta.url)))
    .filter((name) => name.endsWith(".js"))
    .map((name) => `/map_studio_v4/chunks/${name}`);
  expect(chunks.length).toBeGreaterThan(10);
  expect(chunks.filter((chunk) => !requested.has(chunk))).toEqual([]);
});

test("the stage page sizes the frame, names the cell and switches steps", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.goto(`${STAGE}#${cellHash("R02-C01")}`);
  await expect(page.getByRole("note").locator("strong")).toHaveText("Cell R02-C01");
  await expect(page.getByRole("alert")).toHaveCount(0);
  const banner = page.getByRole("note");
  await expect(banner).toContainText("R02-C01");
  await expect(banner).toContainText("not live Home Assistant");
  const box = await page.locator("iframe").boundingBox();
  expect(Math.round(box.width)).toBe(390);
  expect(Math.round(box.height)).toBe(844);
  expect((await snapshot(await stageFrame(page))).workflow).toBe("plans");
  await page.getByRole("button", { name: "2. plan-saved-intelligent" }).click();
  await expect(page).toHaveURL(/step=2/u);
  await expect(page.getByRole("button", { name: "2. plan-saved-intelligent" })).toHaveAttribute("aria-pressed", "true");
  expect((await snapshot(await stageFrame(page))).workflow).toBe("plan");
});

test("the saved-map walkthrough opens a dated comparison", async ({ page }) => {
  await openFrame(page, "steps=history-comparison");
  const state = await snapshot(page);
  expect(state.workflow).toBe("history");
  const comparison = page.locator("matic-map-comparison-v4");
  await expect(comparison.getByRole("region", { name: "Compare saved maps" })).toBeVisible();
  const selected = await comparison.locator("select").evaluateAll((items) => items.map((item) => item.value));
  expect(selected).toEqual(["2".padStart(32, "0"), "1".padStart(32, "0")]);
  await expect(comparison.getByRole("status")).toContainText("shown side by side");
});

test("a precise tour stop sends the dragged position and heading without saving by default", async ({ page }) => {
  await openFrame(page, "steps=photos");
  const gallery = page.locator("matic-photo-gallery-v4");
  await gallery.getByRole("button", { name: "Photo check", exact: true }).click();
  await gallery.evaluate(el => {
    window.cameraCalls = [];
    el.backend.service = async (domain, action, data) => {
      window.cameraCalls.push({ domain, action, data });
      return { robots: [{entity_id:"vacuum.preview", photos:[{room:"Kitchen"}]}] };
    };

  });
  const floor = gallery.locator("svg.floor");
  const kitchen = floor.getByRole("button", { name: "Kitchen" });
  await kitchen.click();
  await kitchen.click();
  await gallery.getByRole("button", { name: "Set position" }).click();
  const drag = async (pin, dx, dy) => {
    const box = await pin.boundingBox();
    const x = box.x + box.width/2, y = box.y + box.height/2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x+dx, y+dy, {steps:5});
    await page.mouse.up();
  };
  const pins = floor.locator(".camera .pin");
  await drag(pins.last(), -12, 8);
  await drag(pins.first(), -10, -18);
  const angle = Number(await gallery.getByRole("slider").inputValue());
  expect(angle).toBeGreaterThan(0);
  await gallery.getByLabel("Photos at this viewpoint").selectOption("2");
  await gallery.getByRole("button", { name:"Done", exact:true }).click();
  await expect(floor.locator(".overview .cone")).toHaveCount(2);
  await expect(floor.locator(".overview .caption")).toHaveText("Kitchen");
  await expect(gallery.locator(".stop")).toContainText("Camera set");
  await kitchen.click();
  await expect(gallery.getByRole("slider")).toHaveValue(String(angle));
  await gallery.getByRole("button", { name: "Done", exact: true }).click();
  expect(await page.evaluate(() => window.cameraCalls)).toEqual([]);
  await gallery.getByRole("button", {name:"Start check"}).click();
  await expect.poll(() => page.evaluate(() => window.cameraCalls.length)).toBe(1);
  const [call] = await page.evaluate(() => window.cameraCalls);
  expect(call.action).toBe("run_photo_tour");
  const [stop] = call.data.stops;
  expect(stop).toMatchObject({room:"room-a",look_around:2,pose:{map_session_key:"a".repeat(64)}});
  expect(stop.pose.x).toBeLessThan(2.25);
  expect(stop.pose.y).toBeLessThan(1.75);
  expect(Math.round(stop.pose.heading*180/Math.PI)).toBe(angle);
});

test("a saved camera can be reused and dragged earlier in a check", async ({ page }) => {
  await openFrame(page, "steps=photos");
  const gallery = page.locator("matic-photo-gallery-v4");
  await gallery.getByRole("button", { name: "Photo check", exact: true }).click();
  await gallery.evaluate(el => {
    window.cameraCalls = [];
    el.backend.saveViewpoint = async (_, value) => {
      window.cameraCalls.push({action:"save", data:value});
      return {...value, id:"new", roomId:"room-a", missionId:7};
    };
  });
  const kitchen = gallery.locator("svg.floor").getByRole("button", { name:"Kitchen" });
  await kitchen.click();
  await kitchen.click();
  await gallery.getByRole("button", { name:"Set position" }).click();
  await gallery.getByRole("button", { name:"Save as viewpoint" }).click();
  await gallery.getByRole("textbox", { name:"Viewpoint name" }).fill("Sink");
  await gallery.getByRole("button", { name:"Save", exact:true }).click();
  await expect(gallery.getByText("Viewpoint saved.")).toBeVisible();
  await gallery.getByRole("button", { name:"Done", exact:true }).click();
  await gallery.getByLabel("Add a stop").selectOption({label:"Sink"});
  await expect(gallery.locator(".overview .number")).toHaveText("2");
  const handles = gallery.locator(".handle");
  await handles.last().dragTo(handles.first());
  await expect(gallery.locator(".stop bdi")).toHaveText(["Sink", "Kitchen"]);
  expect(await page.evaluate(() => window.cameraCalls.map(c => c.action))).toEqual(["save"]);
});

test("Photos walkthrough covers populated, empty and forbidden libraries", async ({ page }) => {
  await openFrame(page, "steps=photos");
  let gallery = page.locator("matic-photo-gallery-v4");
  await expect(page.getByRole("heading", { name: "Photos", exact: true })).toBeVisible();
  await expect(gallery.getByRole("group", { name: "Filter photos" })).toBeVisible();

  await gallery.getByRole("button", { name: "Photo check", exact: true }).click();
  const floor = gallery.locator("svg.floor");
  await expect(floor.getByRole("button", { name: "Bedroom" })).toHaveCount(0);
  await floor.getByRole("button", { name: "Kitchen" }).click();
  await floor.getByRole("button", { name: "Office" }).press("Enter");
  await expect(floor.locator(".selected .number")).toHaveText(["1", "2"]);
  await expect(gallery.locator(".stop bdi")).toHaveText(["Kitchen", "Office"]);
  await floor.getByRole("button", { name: "Kitchen" }).click();
  await expect(gallery.getByLabel("Add a stop")).toBeHidden();
  await gallery.getByRole("button", {name:"Set position"}).click();
  const slider = gallery.getByRole("slider", {name:"Camera direction"});
  await slider.fill("35");
  await expect(gallery.locator("output")).toHaveText("35°");
  await floor.getByRole("group", {name:"Camera direction"}).press("ArrowUp");
  await expect(slider).toHaveValue("40");
  await gallery.getByRole("button", {name:"Later"}).click();
  await gallery.getByRole("button", {name:"Done", exact:true}).click();
  await expect(floor.getByRole("button", { name: "Office" }).locator(".number")).toHaveText("1");
  await floor.getByRole("button", {name:"Kitchen"}).click();
  await gallery.getByRole("button", {name:"Remove", exact:true}).click();
  await gallery.getByLabel("Add a stop").selectOption("v:back-door");
  await expect(gallery.locator(".stop bdi")).toHaveText(["Office", "Back door"]);
  await expect(gallery.getByText("2 of 12 photos")).toBeVisible();

  await openFrame(page, "steps=photos,photos-empty&step=2");
  gallery = page.locator("matic-photo-gallery-v4");
  await expect(gallery).toContainText("No photos yet.");

  await openFrame(page, "steps=photos,photos-access&step=2");
  gallery = page.locator("matic-photo-gallery-v4");
  await expect(gallery.getByRole("alert")).toContainText("Couldn't load the photos.");
  await expect(gallery.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("Photo check walkthrough stages setup, aim, running, finished and refused tours", async ({ page }) => {
  const staged = async (step) => {
    await openFrame(page, `steps=${step}`);
    expect(await page.locator("html").getAttribute("data-stage-error")).toBeNull();
    return page.locator("matic-photo-gallery-v4");
  };
  let gallery = await staged("photos-tour-setup");
  await expect(gallery.locator(".stop bdi")).toHaveText(["Kitchen", "Living room", "Office"]);
  await expect(gallery.getByRole("button", { name: "Start check" })).toBeEnabled();

  gallery = await staged("photos-tour-adjust");
  await expect(gallery.getByRole("slider", { name: "Camera direction" })).toBeVisible();
  await expect(gallery.getByRole("button", { name: "Start check" })).toBeHidden();

  gallery = await staged("photos-tour-running");
  const live = gallery.locator("matic-photo-actions-v4");
  await expect(live.getByRole("status")).toHaveText("Living room");
  await expect(live.locator(".live li")).toHaveText([/Office\s*Saved/, /Kitchen\s*Saved/, /Living room\s*Now/]);
  await expect(gallery.locator(".live-album .shot")).toHaveCount(2);
  await expect(live.getByRole("button", { name: "Stop check" })).toBeInViewport();

  gallery = await staged("photos-tour-done");
  await expect(gallery.getByRole("heading", { name: "Check finished" })).toBeVisible();
  await expect(gallery.getByText("Office: Simulated answer: the window is closed.")).toBeVisible();
  await expect(gallery.locator(".album-heading").first()).toHaveText(/^Photo check .* · 2 photos$/);

  gallery = await staged("photos-tour-error");
  await expect(gallery.getByRole("alert")).toHaveText(/below 20%, so the check didn’t finish\. Charge the robot and check any photos below, then try again\./);
  await expect(gallery.locator(".stop bdi")).toHaveText(["Kitchen"]);
});

test("theme and direction stage Home Assistant's dark palette and RTL", async ({ page }) => {
  await openFrame(page, "steps=ready&theme=dark&dir=rtl");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const background = await page.evaluate((tag) =>
    document.querySelector(tag).style.getPropertyValue("--primary-background-color"), GALLERY);
  expect(background).toBe("#111111");
});

test("the pseudo-language translates every common key and keeps placeholders", async ({ page }) => {
  await openFrame(page, "steps=rooms&lang=xa");
  const result = await page.evaluate((tag) => {
    const { localize } = document.querySelector(tag);
    return {
      plain: localize("component.matic_robot.common.area_erase"),
      counted: localize("component.matic_robot.common.v4_rooms_more", { count: 3 }),
      // Drawn on the canvas, so no text check on the page can see it.
      canvas: localize("component.matic_robot.common.v4_last_seen_during_run"),
      missing: localize("component.matic_robot.common.not_a_key"),
    };
  }, GALLERY);
  expect(result.plain).toMatch(/^\[Éŕåšé·+\]$/u);
  expect(result.canvas).toMatch(/^\[.+\]$/u);
  expect(result.counted).toContain("3");
  expect(result.counted).not.toContain("{count}");
  expect(result.missing).toBe("component.matic_robot.common.not_a_key");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-XA");
  // The rooms heading is drawn through the synthetic language.
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText(/^\[.+\]$/u);
});

test("a misspelled step is reported, not staged as another state", async ({ page }) => {
  await page.goto(`${STAGE}#cell=R99-C01&steps=plan-savd&w=390&h=844`);
  await expect(page.getByRole("alert")).toContainText('Unknown step "plan-savd"');
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.goto(`${FRAME}#steps=plan-savd`);
  await expect(page.locator("html")).toHaveAttribute("data-stage-error", /plan-savd/u);
  await expect(page.locator(GALLERY)).toHaveCount(0);
  await page.goto("about:blank");
  await page.goto(`${FRAME}#steps=ready&widht=390`);
  await expect(page.locator("html")).toHaveAttribute("data-stage-error", /Unknown setting "widht"/u);
});

test("forced colours are flagged unless the browser has them on", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium emulates forced colours.");
  await page.goto(`${STAGE}#steps=ready&contrast=forced&motion=reduce&w=1024&h=768`);
  await expect(page.getByText("Forced colours are off in this browser.", { exact: false })).toBeVisible();
  await expect(page.getByText("Reduced motion is off in this browser.", { exact: false })).toBeVisible();
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await page.reload();
  await stageFrame(page);
  await expect(page.getByText("Forced colours are off in this browser.", { exact: false })).toHaveCount(0);
  await expect(page.getByText("Reduced motion is off in this browser.", { exact: false })).toHaveCount(0);
});

test("every walkthrough cell's hash parses without an error", async ({ page }) => {
  await page.goto("/");
  const ids = cellIds();
  expect(ids).toHaveLength(162);
  const errors = await page.evaluate(async (hashes) => {
    const { parseStageHash } = await import("/map_studio_v4-review/stage.js");
    return hashes.flatMap((hash) => parseStageHash(hash).errors.map((error) => `${hash}: ${error}`));
  }, ids.map((id) => cellHash(id)));
  expect(errors).toEqual([]);
  expect(findCell("R19-C01")).toBeNull();
});

test("a cell ID staged with another cell's settings is refused, not labelled as that cell", async ({ page }) => {
  await page.goto(`${STAGE}#cell=R01-C01&steps=plans&w=1024&h=768`);
  await expect(page.getByRole("alert")).toContainText("do not match cell R01-C01");
  await expect(page.getByRole("note")).not.toContainText(/^Cell R01-C01/u);
  await expect(page.getByRole("note").locator("strong")).toHaveText("Not cell R01-C01");
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.goto(`${FRAME}#cell=R01-C01&steps=plans&w=1024&h=768`);
  await expect(page.locator("html")).toHaveAttribute("data-stage-error", /do not match cell R01-C01/u);
  const errors = await page.evaluate(async (hashes) => {
    const { parseStageHash } = await import("/map_studio_v4-review/stage.js");
    return hashes.map((hash) => parseStageHash(hash).errors);
  }, [`${cellHash("R01-C01")}&step=2`, "cell=R19-C01&steps=ready", "steps=plans&w=1024&h=768"]);
  expect(errors[0]).toEqual([]);
  expect(errors[1].join()).toContain("R19-C01 is not a walkthrough cell");
  expect(errors[2]).toEqual([]);
});

test("--print on a read-out cell launches no browser", async ({ browserName }) => {
  test.skip(browserName !== "chromium", "The script does not depend on the test browser.");
  const script = fileURLToPath(new URL("../../scripts/stage_walkthrough.mjs", import.meta.url));
  // No browser binaries: any launch fails, so only a launch-free run prints the line.
  const child = spawn(process.execPath, [script, "R02-C09", "--print", "--port", "0"], {
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: "/nonexistent-playwright-browsers" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  try {
    await expect.poll(() => output, { timeout: 15_000 }).toMatch(/Not opening a browser \(--print\)\.|Error/u);
    expect(output).toContain("Not opening a browser (--print).");
    expect(output).not.toContain("accessibility tree");
    expect(child.exitCode).toBeNull();
  } finally {
    child.kill("SIGTERM");
  }
});

test("three cells land in their first step at their size", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1100 });
  for (const [id, workflow, width, height] of [
    ["R02-C03", "plans", 1024, 768],
    ["R05-C02", "draw", 844, 390],
    ["R03-C07", "plan", 390, 844],
  ]) {
    await page.goto(`${STAGE}#${cellHash(id)}`);
    const frame = await stageFrame(page);
    expect((await snapshot(frame)).workflow).toBe(workflow);
    const box = await page.locator("iframe").boundingBox();
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([width, height]);
  }
});

test("staging binds to this computer unless the network is asked for", async ({ browserName }) => {
  test.skip(browserName !== "chromium", "Server binding does not depend on the browser.");
  const local = await startStaging({ port: 0 });
  try {
    expect(local.server.address().address).toBe("127.0.0.1");
    expect(local.origins).toHaveLength(1);
  } finally {
    await local.close();
  }
  expect(local.server.listening).toBe(false);
  const lan = await startStaging({ port: 0, lan: true });
  try {
    expect(lan.server.address().address).toBe("0.0.0.0");
  } finally {
    await lan.close();
  }
  expect(lan.server.listening).toBe(false);
});
