import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { settleWorkspace } from "./map_studio_v4_gallery.mjs";
import { axeFindings, loadGallery, openEmptyPicker } from "./map_studio_v4_spec_support.mjs";

test.describe("Map Studio accessibility baselines", () => {
  for (const scenario of ["ready", "rooms", "plans", "plan-saved-intelligent", "plan-saved-ordered", "plan-edit-ordered", "plan-run-paused", "plan-run-blocked", "plan-new", "plan-dirty",
    "plan-cadence-shared", "plan-cadence-blocked", "plan-schedule-available", "plan-schedule-joining", "plan-schedule-conflict",
    "draw", "history", "cleaning", "access",
    // The Draw, area review, history and Full map states.
    "draw-points", "draw-redraw", "area-review-saved", "area-review-stale", "history-floors", "full-map-cleaning",
    // Home by state and the Rooms states.
    "rooms-ready", "rooms-busy", "rooms-failed", "rooms-empty", "room-limit", "home-plan-due", "home-plan-paused",
    "problem", "map-unavailable", "empty", "robot-offline"]) {
    for (const [width, height] of [[390, 844], [1024, 768]]) {
      const narrow = width < 1024;
      test(`${scenario} at ${width} has no serious axe finding and no name on an unnamed role${narrow ? " @mobile" : ""}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        const gallery = await loadGallery(page, { scenario, narrow });
        await settleWorkspace(gallery);
        const { violations, incomplete } = await new AxeBuilder({ page }).analyze();
        expect(axeFindings(violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
        expect(axeFindings(incomplete.filter(({ id }) => id === "aria-prohibited-attr"))).toEqual([]);
      });
    }
  }

  // Whole-clean settings live in a modal; Set per room hands off to a room row.
  test("Rooms settings modal and per-room controls have no serious axe finding", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const gallery = await loadGallery(page, { scenario: "rooms-ready" });
    await settleWorkspace(gallery);
    await gallery.getByRole("button", { name: /^Cleaning settings/ }).click();
    const dialog = gallery.getByRole("dialog", { name: "Cleaning settings" });
    await expect(dialog.getByRole("switch", { name: "Use room schedules" })).toBeVisible();
    await dialog.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const { violations, incomplete } = await new AxeBuilder({ page }).analyze();
    expect(axeFindings(violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
    expect(axeFindings(incomplete.filter(({ id }) => id === "aria-prohibited-attr"))).toEqual([]);
    await dialog.getByRole("button", { name: "Set per room" }).click();
    const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen", exact: true });
    await expect(kitchen).toHaveAttribute("aria-expanded", "true");
    await expect(gallery.getByLabel("Cleaning mode for Kitchen")).toBeVisible();
    const result = await new AxeBuilder({ page }).analyze();
    expect(axeFindings(result.violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
    expect(axeFindings(result.incomplete.filter(({ id }) => id === "aria-prohibited-attr"))).toEqual([]);
  });

  // Forced colors, RTL and the dark tints (MS-HOME-11).
  for (const [label, setup] of [
    ["dark", (page) => page.emulateMedia({ colorScheme: "dark" })],
    // The parsed <html> replaces the one an init script would set dir on, so
    // the direction is set once the page is up.
    ["RTL", (page) => page.evaluate(() => { document.documentElement.dir = "rtl"; })],
    ["forced colors", (page) => page.emulateMedia({ forcedColors: "active" })],
  ]) {
    test(`rooms-ready at 390 in ${label} has no serious axe finding and keeps Settings in its row @mobile`, async ({ page }) => {
      if (label !== "RTL") await setup(page);
      await page.setViewportSize({ width: 390, height: 844 });
      const gallery = await loadGallery(page, { scenario: "rooms-ready", narrow: true });
      if (label === "RTL") await setup(page);
      await settleWorkspace(gallery);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).direction)).toBe(label === "RTL" ? "rtl" : "ltr");
      await gallery.getByRole("button", { name: "Expand panel" }).click();
      const kitchen = gallery.getByRole("button", { name: "Settings for Kitchen", exact: true });
      await expect(kitchen).toBeVisible();
      // The row is a bare li with no role of its own: the listitem that holds the button.
      const row = await kitchen.locator("xpath=ancestor::li").boundingBox();
      const button = await kitchen.boundingBox();
      expect(button.x).toBeGreaterThanOrEqual(row.x - 0.5);
      expect(button.x + button.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
      // Under forced colors the platform owns every colour and axe 4.13 has
      // no forced-colors handling: Linux WebKit's emulated system colours
      // fail its contrast rule, so that rule is not a finding
      // there; the forced-colors styles are asserted instead. Dark and RTL
      // keep the full rule set.
      const forced = label === "forced colors";
      await expect.poll(() => page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(forced);
      const builder = new AxeBuilder({ page });
      const { violations, incomplete } = await (forced ? builder.disableRules(["color-contrast"]) : builder).analyze();
      expect(axeFindings(violations.filter(({ impact }) => impact === "serious" || impact === "critical"))).toEqual([]);
      expect(axeFindings(incomplete.filter(({ id }) => id === "aria-prohibited-attr"))).toEqual([]);
      // Forced colors: the Settings button's edge is ButtonBorder and the
      // primary paints the Highlight pair (WebKit doesn't expose
      // forced-color-adjust, so the colours themselves are compared).
      const system = (name) => page.evaluate((color) => {
        const probe = document.createElement("i");
        probe.style.cssText = `color: ${color}; forced-color-adjust: none`;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      }, name);
      const primary = gallery.locator(".action-bar .ms-btn--primary");
      await expect(primary).toBeVisible();
      expect(await kitchen.evaluate((element) => getComputedStyle(element).borderTopColor) === await system("ButtonBorder")).toBe(forced);
      expect(await primary.evaluate((element) => {
        const { color, backgroundColor } = getComputedStyle(element);
        return [color, backgroundColor];
      })).toEqual(forced ? [await system("HighlightText"), await system("Highlight")] : expect.not.arrayContaining([await system("Highlight")]));
    });
  }

  test("the toast sits in a region named Notifications, so axe finds no content outside a landmark", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const gallery = await loadGallery(page, { scenario: "ready" });
    await settleWorkspace(gallery);
    await gallery.locator("matic-map-shell-v4").evaluate((shell) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail: { type: "set-notice", notice: { tone: "error", key: "v4_notice_audit_sample", fallback: "Sample notice text" } },
      bubbles: true, composed: true,
    })));
    await expect(gallery.getByRole("region", { name: "Notifications" })).toContainText("Sample notice text");
    const { violations } = await new AxeBuilder({ page }).withRules(["region"]).analyze();
    expect(axeFindings(violations)).toEqual([]);
  });

  // The help popover's title continues the outline under the app's h1, so it
  // is an h2; its size comes from its class, not its level.
  test("the help popover's title is an h2 that keeps the heading order valid", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const gallery = await loadGallery(page, { scenario: "ready" });
    await settleWorkspace(gallery);
    await gallery.getByRole("button", { name: "View", exact: true }).click();
    await gallery.getByRole("group", { name: "Map view" }).getByRole("button", { name: "Map controls", exact: true }).click();
    const title = gallery.getByRole("dialog", { name: "How to move the map" }).getByRole("heading", { name: "How to move the map" });
    await expect(title).toHaveJSProperty("tagName", "H2");
    await expect(title).toHaveCSS("font-size", "13px");
    const { violations } = await new AxeBuilder({ page }).withRules(["heading-order"]).analyze();
    expect(axeFindings(violations)).toEqual([]);
  });

  // MS-AXE-02: a scrolling body is a region named by the h2, and it and the
  // capped pinned top above it (which holds the h2) are tab stops only while
  // they overflow with nothing inside to Tab to; a pinned top that is a tab
  // stop is a group named by the h2 (a second region of that name would make
  // the landmark ambiguous). The stage fills the viewport, so a
  // resize after the first layout must be caught too. 360x480 is a small
  // phone with the regular sheet at half; a landscape phone (under 480 px
  // tall) gets the compact sheet, whose full height leaves these tops
  // unclipped (compact_layout spec).
  // Home's heading is for assistive technology and every other place but a
  // space root has Back, so a pinned top overflows with nothing to Tab to only
  // on a root whose title outgrows half a small phone's sheet.
  const LONG_TITLE = "Plans for every room, custom area and floor of this home, ".repeat(3).trim();
  const openScroller = async (page, scenario, width, height, longTitle = null, longEmptyDescription = null) => {
    await page.setViewportSize({ width, height });
    const gallery = await loadGallery(page, { scenario, narrow: width < 1024 });
    if (longTitle || longEmptyDescription) await gallery.evaluate((element, values) => {
      element.localize = (key) => key.endsWith(".v4_space_plans") ? values.title
        : key.endsWith(".v4_no_rooms_plans") ? values.emptyDescription : key;
    }, { title: longTitle, emptyDescription: longEmptyDescription });
    await settleWorkspace(gallery);
    await gallery.locator(".stage").evaluate((stage) => {
      Object.assign(stage.style, { blockSize: "100dvh", minBlockSize: "0", maxInlineSize: "none" });
    });
    await settleWorkspace(gallery);
    const heading = gallery.getByRole("heading", { level: 2 }).first();
    const title = (await heading.textContent()).trim();
    return { gallery, heading, body: gallery.getByRole("region", { name: title, exact: true }).last() };
  };
  const scrollerState = (element, top) => element.evaluate((node, pinned) => {
    const target = pinned ? node.closest(".panel-top") : node;
    const tabbable = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";
    // Workflow bodies can contain another custom element (for example the
    // plan picker). Inspect the whole composed subtree, not just one host.
    const containsTabbable = (root) => Boolean(root.querySelector(tabbable))
      || [...root.querySelectorAll("*")].some((child) => child.shadowRoot && containsTabbable(child.shadowRoot));
    return {
      overflows: target.scrollHeight > target.clientHeight,
      focusableChild: containsTabbable(target),
      tabindex: target.getAttribute("tabindex"),
      role: target.getAttribute("role"),
      named: target.getAttribute("aria-labelledby") === "workspace-title",
    };
  }, top);

  test("a scroller is a tab stop only while it overflows without a focusable child @mobile", async ({ page }) => {
    const scroller = async (scenario, width, height, which) => {
      const { heading, body } = await openScroller(page, scenario, width, height);
      return scrollerState(which === "body" ? body : heading, which === "top");
    };
    // A long localized empty description makes the text-only body overflow
    // without adding controls that would already make it keyboard reachable.
    const longEmptyDescription = "This floor has no rooms yet. Name rooms in the Matic app to see them here. "
      .repeat(8);
    const empty = await openScroller(page, "rooms-empty", 360, 480, null, longEmptyDescription);
    expect(await scrollerState(empty.body, false), "rooms-empty body with long localized copy").toEqual({ overflows: true, focusableChild: false, tabindex: "0", role: "region", named: true });
    expect(await scroller("plans", 360, 480, "body"), "plans body on a small phone").toEqual({ overflows: true, focusableChild: true, tabindex: null, role: "region", named: true });
    expect(await scroller("access", 1440, 900, "body"), "access body on a desktop").toEqual({ overflows: false, focusableChild: false, tabindex: null, role: "region", named: true });
    const { heading } = await openScroller(page, "plans", 360, 480, LONG_TITLE);
    expect(await scrollerState(heading, true), "a long root title on a small phone").toEqual({ overflows: true, focusableChild: false, tabindex: "0", role: "group", named: true });
    expect(await scroller("ready", 360, 480, "top"), "ready pinned top on a small phone").toEqual({ overflows: false, focusableChild: false, tabindex: null, role: null, named: false });
  });

  test("a focused tab-stop scroller shows a 2 px ring inset 2 px and stays a tab stop until it loses focus @mobile", async ({ page }) => {
    const longEmptyDescription = "This floor has no rooms yet. Name rooms in the Matic app to see them here. "
      .repeat(8);
    const { gallery, body } = await openScroller(page, "rooms-empty", 360, 480, null, longEmptyDescription);
    await expect(body).toHaveAttribute("tabindex", "0");
    await body.focus();
    expect(await body.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.outlineColor];
    })).toEqual(["solid", "2px", "-2px", "rgb(6, 120, 206)"]);
    // A taller phone keeps the narrow layout (and so this body) but stops it
    // overflowing.
    await page.setViewportSize({ width: 390, height: 844 });
    await settleWorkspace(gallery);
    await expect.poll(() => scrollerState(body, false), "no longer overflowing, but focused").toMatchObject({ overflows: false, tabindex: "0" });
    await gallery.getByRole("heading", { level: 2 }).first().focus();
    await expect.poll(() => scrollerState(body, false), "after blur").toMatchObject({ overflows: false, tabindex: null });
  });

  // The pinned top is re-checked when its content changes: a notice brings a
  // Close button, so it stops being a tab stop until the notice goes.
  test("the pinned top is a tab stop only while no notice gives it a control @mobile", async ({ page }) => {
    const { gallery, heading } = await openScroller(page, "plans", 360, 480, LONG_TITLE);
    const notice = (value) => gallery.locator("matic-map-shell-v4").evaluate((shell, next) => shell.dispatchEvent(new CustomEvent("matic-workspace-intent", {
      detail: { type: "set-notice", notice: next }, bubbles: true, composed: true,
    })), value);
    await expect.poll(() => scrollerState(heading, true)).toMatchObject({ focusableChild: false, tabindex: "0", role: "group", named: true });
    const { violations } = await new AxeBuilder({ page }).withRules(["landmark-unique", "aria-allowed-role"]).analyze();
    expect(axeFindings(violations), "the body stays the only region named by the h2").toEqual([]);
    await notice({ tone: "warning", key: "v4_notice_sample", fallback: "Sample notice text" });
    await expect(gallery.locator("[data-notice-slot]")).toBeVisible();
    await expect.poll(() => scrollerState(heading, true), "with a notice").toMatchObject({ focusableChild: true, tabindex: null, role: null, named: false });
    await notice(null);
    await expect.poll(() => scrollerState(heading, true), "after the notice").toMatchObject({ focusableChild: false, tabindex: "0", role: "group", named: true });
  });

  // MS-AXE-03: HA's fill pair is kept at 4.5:1, else the
  // fill steps 5% toward black (white under a darker label) until it reaches
  // it, else the label becomes whichever of black or white contrasts more.
  test("primary and Stop resolve HA's theme colours to a 4.5:1 pair @mobile", async ({ page }) => {
    const luminance = (rgb) => rgb.reduce((sum, channel, index) => {
      const value = channel / 255;
      return sum + [0.2126, 0.7152, 0.0722][index] * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    }, 0);
    const pair = async (button) => {
      const [label, fill] = await button.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.color, style.backgroundColor];
      });
      const [high, low] = [label, fill].map((color) => luminance(color.match(/\d+/gu).slice(0, 3).map(Number))).sort((x, y) => y - x);
      return { label, fill, ratio: Math.round(((high + 0.05) / (low + 0.05)) * 100) / 100 };
    };
    const theme = (vars) => page.evaluate((values) => {
      for (const [name, value] of Object.entries(values)) document.documentElement.style.setProperty(name, value);
    }, vars);
    await page.setViewportSize({ width: 390, height: 844 });
    const gallery = await loadGallery(page, { scenario: "cleaning", narrow: true });
    await settleWorkspace(gallery);
    await theme({ "--primary-color": "#009ac7", "--text-primary-color": "#ffffff", "--error-color": "#db4437" });
    const stop = gallery.getByRole("button", { name: "Stop cleaning" });
    await expect.poll(() => pair(stop), "Stop: white on #db4437 is 4.29:1").toEqual({ label: "rgb(255, 255, 255)", fill: "rgb(208, 65, 52)", ratio: 4.68 });

    await openEmptyPicker(gallery);
    const create = gallery.getByRole("button", { name: "Create a plan" });
    await expect.poll(() => pair(create), "primary: white on #009ac7 is 3.26:1").toEqual({ label: "rgb(255, 255, 255)", fill: "rgb(0, 123, 159)", ratio: 4.85 });
    await theme({ "--primary-color": "#0b5394" });
    await expect.poll(() => pair(create), "a passing pair is kept").toEqual({ label: "rgb(255, 255, 255)", fill: "rgb(11, 83, 148)", ratio: 7.84 });
    await theme({ "--primary-color": "#808080", "--text-primary-color": "#777777" });
    await expect.poll(() => pair(create), "no 5% step reaches 4.5:1").toEqual({ label: "rgb(0, 0, 0)", fill: "rgb(128, 128, 128)", ratio: 5.32 });
  });
});
