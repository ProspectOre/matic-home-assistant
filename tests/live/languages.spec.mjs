// Matic Map in a user's own language on a real Home Assistant, which picks the
// translation file and passes the texts to the panel.
import { expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { test } from "./live_robot.mjs";

const strings = (language) => JSON.parse(readFileSync(
  new URL(`../../custom_components/matic_robot/translations/${language}.json`, import.meta.url), "utf8"));

/** Every key of the English texts with these words. */
const keysOf = (node, words, path = []) => Object.entries(node).flatMap(([key, value]) => typeof value === "string"
  ? value === words ? [[...path, key]] : [] : keysOf(value, words, [...path, key]));
const translated = (language, words) => new Set(keysOf(strings("en"), words)
  .map((path) => path.reduce((node, key) => node[key], strings(language))));

for (const language of ["es", "es-419", "fr"]) {
  test(`Matic Map speaks ${language} to a user whose Home Assistant does`, async ({ page }) => {
    await page.addInitScript((chosen) => localStorage.setItem("selectedLanguage", JSON.stringify(chosen)), language);
    await page.goto("/matic-map");
    for (const words of ["Clean everything", "Activity"]) {
      const names = [...translated(language, words)];
      expect(names.length).toBeGreaterThan(0);
      expect(names).not.toContain(words);
      await expect(page.getByText(new RegExp(`^\\s*(?:${names.join("|")})\\s*$`, "u")).filter({ visible: true }).first(), words)
        .toBeVisible({ timeout: 30_000 });
    }
  });
}
