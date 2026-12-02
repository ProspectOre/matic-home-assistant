import { defineConfig, devices } from "@playwright/test";

const python = process.env.MATIC_E2E_PYTHON ?? process.env.PYTHON ?? "python";
const port = Number(process.env.MATIC_LIVE_PORT ?? 8123);
const baseURL = `http://127.0.0.1:${port}`;
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

// Matic Map in a real Home Assistant, paired to the simulated robot
// (tests/live/server.py). The server holds one robot, so tests run serially.
export default defineConfig({
  testDir: "./tests/live",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL,
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `${shellQuote(python)} tests/live/server.py --port ${port} --control-port ${port + 1}`,
    // The panel route exists once the integration has registered it.
    url: `${baseURL}/matic-map`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
