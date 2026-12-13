import { expect, test } from "@playwright/test";
import { closeArchive, mountArchive } from "./archive_workspace_fixture.mjs";
import { textContrastRatios } from "./text-contrast.mjs";

for (const scheme of ["light", "dark"]) {
  test(`Archive access retry meets text contrast at phone width in ${scheme} @mobile`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await mountArchive(page);
    await page.evaluate(() => {
      const { element, control } = window.archiveRun;
      element.emit = (event) => control.events.push(event);
      control.deny = true;
    });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const retry = page.getByRole("button", { name: "Retry access", exact: true });
    await expect(retry).toBeVisible();
    expect((await textContrastRatios(retry))[0]).toBeGreaterThanOrEqual(4.5);
    await closeArchive(page);
  });
}
