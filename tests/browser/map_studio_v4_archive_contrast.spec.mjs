import { expect, test } from "@playwright/test";
import { loadGallery } from "./map_studio_v4_gallery_fixture.mjs";
import { textContrastRatios } from "./text-contrast.mjs";

for (const scheme of ["light", "dark"]) {
  test(`Archive access retry meets text contrast at phone width in ${scheme} @mobile`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const gallery = await loadGallery(page, { scenario: "history-floors", narrow: true });
    const retry = gallery.getByRole("button", { name: "Retry access", exact: true });
    await expect(retry).toBeVisible();
    expect((await textContrastRatios(retry))[0]).toBeGreaterThanOrEqual(4.5);
  });
}
