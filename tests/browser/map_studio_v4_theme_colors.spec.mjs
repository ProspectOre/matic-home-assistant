import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { loadGallery, openEmptyPicker } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio resolved theme colours", () => {
  const HA_LIGHT = { "--primary-color": "#009ac7", "--text-primary-color": "#ffffff", "--error-color": "#db4437", "--card-background-color": "#ffffff", "--secondary-background-color": "#e5e5e5", "--primary-text-color": "#141414" };
  const HA_DARK = { ...HA_LIGHT, "--card-background-color": "#1c1c1c", "--secondary-background-color": "#282828", "--primary-text-color": "#e1e1e1" };
  // `rgb()` and `color(srgb …)` (color-mix results) as 0-255 channels.
  const channels = (css) => {
    const values = css.match(/[\d.]+/gu).map(Number);
    return css.startsWith("color(srgb") ? values.slice(0, 3).map((value) => value * 255) : values.slice(0, 3);
  };
  const luminance = (rgb) => rgb.reduce((sum, channel, index) => {
    const value = channel / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
  const ratio = (a, b) => {
    const [high, low] = [a, b].map((css) => luminance(channels(css))).sort((x, y) => y - x);
    return Math.round(((high + 0.05) / (low + 0.05)) * 100) / 100;
  };
  const theme = (page, vars) => page.evaluate((values) => {
    for (const [name, value] of Object.entries(values)) document.documentElement.style.setProperty(name, value);
  }, vars);
  const style = (locator, property) => locator.evaluate((element, name) => getComputedStyle(element)[name], property);
  // A computed colour in any syntax (color-mix gives oklab or color()) as
  // the sRGB pixel the browser paints.
  const paint = (locator, property) => locator.evaluate((element, name) => {
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { colorSpace: "srgb" });
    context.fillStyle = getComputedStyle(element)[name];
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return `rgb(${red}, ${green}, ${blue})`;
  }, property);

  test("checked switches keep their knob distinct from a custom theme's indicator", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "plan-saved-intelligent" });
    const toggle = gallery.getByRole("switch", { name: "Plan enabled", exact: true });
    for (const vars of [HA_LIGHT, HA_DARK, { ...HA_LIGHT, "--primary-color": "#777777", "--text-primary-color": "#777777" }]) {
      await theme(page, vars);
      await expect.poll(async () => {
        const colors = await toggle.evaluate((element) => ["::before", "::after"].map((pseudo) => getComputedStyle(element, pseudo).backgroundColor));
        return ratio(...colors);
      }).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("the focus ring reaches 3:1 on both surfaces and danger text 4.5:1 on the card", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const gallery = await loadGallery(page, { scenario: "draw" });
    await settleWorkspace(gallery);
    await gallery.getByRole("button", { name: "Points", exact: true }).click();
    const feedback = gallery.locator(".zone-feedback");
    const ring = async () => {
      // Draw's Back goes to Your areas.
      const button = gallery.getByRole("button", { name: "Back to Your areas", exact: true });
      // A Tab first, so the focus is keyboard focus (:focus-visible).
      await page.keyboard.press("Tab");
      await button.focus();
      return style(button, "outlineColor");
    };
    await theme(page, HA_LIGHT);
    await expect.poll(async () => {
      const color = await ring();
      return { color, sunken: ratio(color, "rgb(229, 229, 229)"), card: ratio(color, "rgb(255, 255, 255)") };
    }, "#009ac7 is 2.59:1 on #e5e5e5").toEqual({ color: "rgb(0, 139, 179)", sunken: 3.12, card: 3.93 });
    await expect.poll(async () => ratio(await style(feedback, "color"), "rgb(255, 255, 255)")).toBeGreaterThanOrEqual(4.5);

    await theme(page, HA_DARK);
    await expect.poll(async () => {
      const color = await ring();
      return { color, sunken: ratio(color, "rgb(40, 40, 40)"), card: ratio(color, "rgb(28, 28, 28)") };
    }, "a passing indicator is kept").toEqual({ color: "rgb(0, 154, 199)", sunken: 4.53, card: 5.23 });
    await expect.poll(async () => ratio(await style(feedback, "color"), "rgb(28, 28, 28)")).toBeGreaterThanOrEqual(4.5);
  });

  test("Delete area text keeps contrast at rest, hover and press in both themes", async ({ page }) => {
    const gallery = await loadGallery(page, { scenario: "area-review-saved" });
    const button = gallery.getByRole("button", { name: "Delete", exact: true });
    for (const vars of [HA_LIGHT, HA_DARK]) {
      await theme(page, vars);
      const check = async () => expect.poll(async () => ratio(await paint(button, "color"), await paint(button, "backgroundColor"))).toBeGreaterThanOrEqual(4.5);
      await check();
      await button.hover();
      await check();
      await page.mouse.down();
      await check();
      await page.mouse.move(0, 0);
      await page.mouse.up();
    }
  });

  // The indicator is checked on every surface it sits on. A light card over
  // a dark sunken surface needs a step away from the card's far end; when no
  // step reaches 3:1 on both, the end colour with the greater minimum wins.
  test("the indicator reaches 3:1 on a light card and a dark sunken surface, or is the end colour that contrasts more", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const gallery = await loadGallery(page, { scenario: "draw" });
    await settleWorkspace(gallery);
    const tool = gallery.getByRole("button", { name: "Paint", exact: true });
    await tool.click();
    await expect(tool).toHaveAttribute("aria-pressed", "true");
    const measure = (card, sunken) => async () => {
      const color = await style(tool, "borderTopColor");
      return { color, card: ratio(color, card), sunken: ratio(color, sunken) };
    };
    await theme(page, { ...HA_LIGHT, "--primary-color": "#000000", "--card-background-color": "#ffffff", "--secondary-background-color": "#000000" });
    await expect.poll(measure("rgb(255, 255, 255)", "rgb(0, 0, 0)"), "black is 1:1 on the black surface; the first step toward white that passes both")
      .toEqual({ color: "rgb(102, 102, 102)", card: 5.74, sunken: 3.66 });
    // #767676 sends the search toward black first, but white's minimum
    // (4.54 on the card) beats black's (4 on #6c6c6c).
    await theme(page, { ...HA_LIGHT, "--primary-color": "#767676", "--card-background-color": "#767676", "--secondary-background-color": "#6c6c6c" });
    await expect.poll(measure("rgb(118, 118, 118)", "rgb(108, 108, 108)"), "no step passes; the end colour with the greater minimum")
      .toEqual({ color: "rgb(255, 255, 255)", card: 4.54, sunken: 5.25 });
    expect(errors).toEqual([]);
  });

  // A filled button's hover and press mix away from its label, so the label
  // keeps 4.5:1 in a dark theme too.
  test("hovered and pressed primary and Stop keep their label at 4.5:1 in HA's dark palette", async ({ page }) => {
    // Reduced motion makes the state colours land at once (tokens.ts).
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    const gallery = await loadGallery(page, { scenario: "cleaning", narrow: true });
    await settleWorkspace(gallery);
    await theme(page, HA_DARK);
    const states = async (button) => {
      await expect.poll(() => style(button, "backgroundColor")).not.toBe("rgb(219, 68, 55)");
      await expect.poll(() => style(button, "backgroundColor")).not.toBe("rgb(0, 154, 199)");
      await button.hover();
      const label = await paint(button, "color");
      const hover = ratio(label, await paint(button, "backgroundColor"));
      await page.mouse.down();
      const active = ratio(label, await paint(button, "backgroundColor"));
      await page.mouse.move(0, 0);
      await page.mouse.up();
      return { label, hover, active };
    };
    expect(await states(gallery.getByRole("button", { name: "Stop cleaning" }))).toEqual({ label: "rgb(255, 255, 255)", hover: 5.97, active: 7.43 });
    await openEmptyPicker(gallery);
    expect(await states(gallery.getByRole("button", { name: "Create a plan" }))).toEqual({ label: "rgb(255, 255, 255)", hover: 6.14, active: 7.61 });
  });

  // An unparsable, transparent or translucent theme colour is never written
  // as a fill: the resolved property goes, so the button shows HA's colour.
  test("a theme colour the resolver cannot measure leaves HA's own colour in place @mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const gallery = await loadGallery(page, { scenario: "plans", narrow: true });
    await openEmptyPicker(gallery);
    const shell = gallery.locator("matic-map-shell-v4");
    const create = gallery.getByRole("button", { name: "Create a plan" });
    const state = async () => ({
      property: await shell.evaluate((element) => element.style.getPropertyValue("--ms-resolved-accent-fill")),
      fill: await style(create, "backgroundColor"),
    });
    await theme(page, HA_LIGHT);
    await expect.poll(state, "HA's default is resolved").toEqual({ property: "rgba(0,123,159,1)", fill: "rgb(0, 123, 159)" });
    await theme(page, { "--primary-color": "not-a-colour" });
    await expect.poll(state, "unparsable").toEqual({ property: "", fill: "rgba(0, 0, 0, 0)" });
    await theme(page, { "--primary-color": "rgba(0, 0, 0, 0)" });
    await expect.poll(state, "transparent").toEqual({ property: "", fill: "rgba(0, 0, 0, 0)" });
    await theme(page, { "--primary-color": "rgba(0, 154, 199, 0.5)" });
    await expect.poll(state, "translucent").toEqual({ property: "", fill: "rgba(0, 154, 199, 0.5)" });
  });

  // Only the contrast resolver needs an opaque colour. The canvas palette
  // draws a translucent theme colour's RGB, and its accent (the selected-room
  // stroke) is the resolved indicator.
  test("the canvas palette keeps a translucent colour's RGB and strokes with the indicator", async ({ page }) => {
    const bundle = await build({
      stdin: { contents: 'export { readCanvasPalette } from "./frontend/map-studio-v4/theme-probe";', resolveDir: process.cwd() },
      bundle: true, format: "esm", write: false,
    });
    await page.route("**/theme-probe-harness.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const palette = await page.evaluate(async () => {
      const { readCanvasPalette } = await import("/theme-probe-harness.js");
      const host = document.createElement("div");
      for (const [name, value] of Object.entries({
        "--ms-accent": "#009ac7",
        "--ms-resolved-indicator": "rgba(0,139,179,1)",
        "--ms-on-accent": "#008bb3",
        "--ms-resolved-on-indicator": "#000000",
        "--ms-surface-card": "rgba(28, 28, 28, 0.5)",
        "--ms-surface-sunken": "rgba(40, 40, 40, 0.8)",
      })) host.style.setProperty(name, value);
      document.body.append(host);
      const { accent, onAccent, plate, roomFill } = readCanvasPalette(host);
      return { accent, onAccent, plate, roomFill };
    });
    expect(palette).toEqual({ accent: [0, 139, 179], onAccent: [0, 0, 0], plate: [28, 28, 28], roomFill: [40, 40, 40] });
  });

  // Every selection and checked state reads the
  // indicator, so with HA's light palette (#009ac7 is 2.59:1 on #e5e5e5)
  // they all show the resolved #008bb3.
  test("pressed buttons, checkboxes, the slider and a checked switch show the resolved indicator", async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 760 });
    const gallery = await loadGallery(page, { scenario: "draw" });
    await settleWorkspace(gallery);
    await theme(page, HA_LIGHT);
    const indicator = "rgb(0, 139, 179)";
    const paint = gallery.getByRole("button", { name: "Paint", exact: true });
    await paint.click();
    await expect(paint).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => style(paint, "borderTopColor"), "pressed tool").toBe(indicator);
    await gallery.getByRole("button", { name: /^Brush width, / }).click();
    await expect.poll(() => style(gallery.getByRole("slider", { name: "Brush width slider" }), "accentColor"), "brush slider").toBe(indicator);

    // Run's "Plan enabled" switch, on for an enabled plan.
    await gallery.evaluate((element) => element.setScenario("plan-saved-intelligent"));
    await settleWorkspace(gallery);
    const enabled = gallery.getByRole("switch", { name: "Plan enabled" });
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => enabled.evaluate((element) => getComputedStyle(element, "::before").backgroundColor), "checked switch").toBe(indicator);
    await gallery.evaluate((element) => element.setScenario("plan-new"));
    await settleWorkspace(gallery);
    await gallery.locator('[data-plan-edit-group="rooms"] > summary').click();
    await expect.poll(() => style(gallery.getByRole("checkbox", { name: /^Include / }).first(), "accentColor"), "plan room").toBe(indicator);
    await gallery.locator('[data-plan-edit-group="cleaning-order"] > summary').click();
    const saved = gallery.getByRole("radiogroup", { name: "Cleaning order" }).locator('[aria-checked="true"]');
    // A checked segment is the raised card on the sunken track, not an outlined button.
    await expect.poll(() => style(saved, "boxShadow"), "checked order").not.toBe("none");
    // Its keyboard focus ring is the indicator (a Tab first makes it :focus-visible).
    await page.keyboard.press("Tab");
    await saved.focus();
    await expect.poll(async () => [await style(saved, "outlineStyle"), await style(saved, "outlineColor")], "focused order")
      .toEqual(["solid", indicator]);

    // The Room names layer row sits in the map's Layers menu.
    await page.setViewportSize({ width: 390, height: 844 });
    const phone = await loadGallery(page, { scenario: "ready", narrow: true });
    await settleWorkspace(phone);
    await theme(page, HA_LIGHT);
    await phone.getByRole("button", { name: "Layers", exact: true }).click();
    const names = phone.locator(".map-control-panel[aria-label='Layers']").getByRole("button", { name: /Room names/ }).locator(".ms-switch");
    await expect.poll(() => names.evaluate((element) => getComputedStyle(element, "::before").backgroundColor), "Room names").toBe(indicator);
  });

  // One ordering rule: a press always shows over hover, for every variant.
  test("a pressed button shows its pressed colour, not its hover colour", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1024, height: 768 });
    const gallery = await loadGallery(page, { scenario: "rooms" });
    await settleWorkspace(gallery);
    const states = async (button) => {
      await button.hover();
      const hover = await style(button, "backgroundColor");
      await page.mouse.down();
      const pressed = await style(button, "backgroundColor");
      await page.mouse.move(0, 0);
      await page.mouse.up();
      return { differ: hover !== pressed };
    };
    await gallery.getByRole("button", { name: "View", exact: true }).click();
    expect(await states(gallery.getByRole("group", { name: "Map view" }).getByRole("button", { name: "Fit map", exact: true })), "plain").toEqual({ differ: true });
    expect(await states(gallery.getByRole("button", { name: "Back to Home" })), "secondary").toEqual({ differ: true });
  });
});
