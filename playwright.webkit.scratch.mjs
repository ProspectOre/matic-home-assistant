import { devices } from "@playwright/test";
import live from "./playwright.live.config.mjs";

const { metadata } = live.projects[0];
const project = (name, device) => ({
  name, metadata, use: { ...devices[device], trace: "retain-on-failure", screenshot: "only-on-failure" },
});
export default {
  ...live,
  forbidOnly: false,
  timeout: 90_000,
  reporter: [["list"]],
  projects: [
    project("chromium-desktop", "Desktop Chrome"),
    project("chromium-phone", "Pixel 7"),
    project("chromium-tablet", "Galaxy Tab S9"),
    project("webkit-desktop", "Desktop Safari"),
    project("webkit-phone", "iPhone 15"),
    project("webkit-tablet", "iPad Pro 11"),
  ],
};
