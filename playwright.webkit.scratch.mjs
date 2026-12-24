import { devices } from "@playwright/test";
import live from "./playwright.live.config.mjs";

const { metadata } = live.projects[0];
const use = { trace: "retain-on-failure", screenshot: "only-on-failure" };
export default {
  ...live,
  forbidOnly: false,
  reporter: [["list"]],
  timeout: 90_000,
  use: { ...live.use, ...use },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], ...use }, metadata },
    { name: "webkit", use: { ...devices["Desktop Safari"], ...use }, metadata },
    { name: "iphone", use: { ...devices["iPhone 15"], ...use }, metadata },
    { name: "ipad", use: { ...devices["iPad Pro 11"], ...use }, metadata },
  ],
};
