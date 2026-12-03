// One CI browser shard: the same slice of every Playwright project.
//
// `playwright test --shard` cuts the whole run into runs of equal test count.
// A WebKit test takes several times as long as a Chromium one, so the shards
// that held WebKit and the mobile projects took twice as long as the rest and
// kept one WebKit browser open for over 300 tests. Slicing each project on its
// own gives every shard an equal share of each browser's work.
//
// Usage: node scripts/browser_shard.mjs <index>/<total>
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import config from "../playwright.config.mjs";

const shard = process.argv[2];
if (!/^\d+\/\d+$/u.test(shard ?? "")) {
  console.error("Usage: node scripts/browser_shard.mjs <index>/<total>");
  process.exit(2);
}
const cli = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
let failed = false;
for (const { name } of config.projects) {
  // Each run clears its output directory, so each project keeps its own.
  const { status } = spawnSync(
    process.execPath,
    [cli, "test", `--project=${name}`, `--shard=${shard}`, `--output=test-results/${name}`],
    { stdio: "inherit" },
  );
  failed ||= status !== 0;
}
process.exit(failed ? 1 : 0);
