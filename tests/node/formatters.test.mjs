import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export * from "./formatters"; export { formatDateTime } from "./localize";',
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { dateFormatter, listFormatter, numberFormatter, relativeFormatter, formatDateTime } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

test("an explicit language, zone and style can be shared between renders", async () => {
  const options = { timeZone: "UTC", dateStyle: "medium" };
  const date = dateFormatter("en", options);
  const count = numberFormatter("fr", { style: "unit", unit: "minute" });
  const list = listFormatter("es");
  const age = relativeFormatter("fr");
  await Promise.resolve();
  assert.equal(dateFormatter("en", { ...options }), date);
  assert.equal(numberFormatter("fr", { style: "unit", unit: "minute" }), count);
  assert.equal(listFormatter("es"), list);
  assert.equal(relativeFormatter("fr"), age);
  assert.notEqual(dateFormatter("fr", options), date);
  assert.notEqual(dateFormatter("en", { ...options, dateStyle: "short" }), date);
  assert.notEqual(numberFormatter("fr", { style: "unit", unit: "hour" }), count);
  assert.notEqual(relativeFormatter("es"), age);
  assert.notEqual(listFormatter("fr"), list);
});

test("a device default is shared within a render and reread on the next one", async () => {
  const local = dateFormatter("en", {});
  const system = dateFormatter(undefined, { timeZone: "UTC" });
  assert.equal(local, dateFormatter("en", {}));
  assert.equal(system, dateFormatter(undefined, { timeZone: "UTC" }));
  await Promise.resolve();
  assert.notEqual(local, dateFormatter("en", {}));
  assert.notEqual(system, dateFormatter(undefined, { timeZone: "UTC" }));
});

test("a change of Home Assistant zone or language takes effect on the same clean", () => {
  const instant = "2026-11-01T06:05:00Z";
  const options = { dateStyle: "long", timeStyle: "short" };
  for (const language of ["es-MX", "fr", "en-US"]) {
    for (const timeZone of ["America/Los_Angeles", "Europe/Paris", "UTC"]) {
      const expected = new Intl.DateTimeFormat(language, { ...options, timeZone }).format(new Date(instant));
      assert.equal(formatDateTime(instant, { language, timeZone }, options), expected);
    }
  }
  for (const language of ["fr", "invalid_locale"]) {
    const expected = new Intl.DateTimeFormat(language === "fr" ? language : undefined, options).format(new Date(instant));
    assert.equal(formatDateTime(instant, { language, timeZone: "Unknown/Zone" }, options), expected);
  }
});

test("old formats are evicted when browsing many time zones", () => {
  const original = dateFormatter("es", { timeZone: "UTC", dateStyle: "full" });
  for (const timeZone of Intl.supportedValuesOf("timeZone").slice(0, 32)) dateFormatter("es", { timeZone });
  assert.notEqual(original, dateFormatter("es", { timeZone: "UTC", dateStyle: "full" }));
});
