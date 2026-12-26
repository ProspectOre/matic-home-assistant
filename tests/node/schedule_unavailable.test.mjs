import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["frontend/map-studio-v4/schedule-data.ts"],
  bundle: true,
  write: false,
  format: "esm",
  plugins: [{
    name: "schedule-icons",
    setup(builder) {
      builder.onResolve({ filter: /^\.\/icons$/ }, () => ({ path: "icons", namespace: "test" }));
      builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: 'export const iconPlan = "";' }));
    },
  }],
});
const { trouble } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
const translate = (_key, fallback) => fallback;
const schedule = { kind: "plan", enabled: true, plan_enabled: true };

test("unavailable schedules explain both offline and unreadable robot schedules", () => {
  const waiting = trouble(translate, { ...schedule, waiting: "robot_unavailable" });
  const skipped = trouble(translate, {
    ...schedule,
    last: { result: "skipped", reason: "robot_unavailable", at: "2026-12-07T09:00:00Z" },
  });
  for (const text of [waiting, skipped]) {
    assert.match(text, /offline/u);
    assert.match(text, /schedules.*read/u);
  }
});

test("all translated unavailable messages mention unread robot schedules", async () => {
  const patterns = {
    en: /schedules.*read/u,
    es: /(leer.*horarios|horarios.*leer)/u,
    "es-419": /(leer.*horarios|horarios.*leer)/u,
    fr: /lire.*horaires/u,
  };
  for (const [locale, pattern] of Object.entries(patterns)) {
    const content = JSON.parse(await readFile(`custom_components/matic_robot/translations/${locale}.json`, "utf8"));
    for (const key of ["v4_schedule_waits_offline", "v4_schedule_skipped_offline"]) {
      assert.match(content.common[key], pattern, `${locale}: ${key}`);
    }
  }
});
