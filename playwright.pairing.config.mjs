import { defineConfig } from "@playwright/test";
import live from "./playwright.live.config.mjs";

// Use a separate run so a fresh installation never shares state with the
// pre-paired suite. The map route appears only after setup has finished.
export default defineConfig({
  ...live,
  testMatch: "**/first_setup.mjs",
  webServer: {
    command: live.webServer.command + " --unpaired",
    timeout: live.webServer.timeout,
    wait: { stdout: /Matic pairing server ready/u },
  },
});
