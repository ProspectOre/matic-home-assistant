import { defineConfig } from "@playwright/test";
import live from "./playwright.live.config.mjs";

// Use a separate run so a fresh installation never shares state with the
// pre-paired suite. The map route appears only after setup has finished.
export default defineConfig({
  ...live,
  testMatch: "**/first_setup.mjs",
  webServer: {
    ...live.webServer,
    command: live.webServer.command + " --unpaired",
    url: live.use.baseURL,
  },
});
