import { defineConfig, devices } from "@playwright/test";
import { liveTimeZone } from "./tests/live/clock.mjs";

const python = process.env.MATIC_E2E_PYTHON ?? process.env.PYTHON ?? "python";
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const port = Number(process.env.MATIC_LIVE_PORT ?? 8123);
const controlPort = Number(process.env.MATIC_LIVE_CONTROL_PORT ?? port + 1);
if (![port, controlPort].every((value) => Number.isInteger(value) && value > 0 && value < 65536)
  || port === controlPort) {
  throw new Error("MATIC_LIVE_PORT and MATIC_LIVE_CONTROL_PORT must be distinct valid TCP ports");
}
const origin = `http://127.0.0.1:${port}`;

// Workers load this config again. Inherit the zone chosen at server startup.
process.env.MATIC_LIVE_TIME_ZONE ??= liveTimeZone(new Date());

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
    baseURL: origin,
    timezoneId: process.env.MATIC_LIVE_TIME_ZONE,
    trace: "off",
  },
  projects: [{
    name: "chromium",
    use: { ...devices["Desktop Chrome"] },
    metadata: { liveSimulatorControlURL: `http://127.0.0.1:${controlPort}` },
  }],
  webServer: {
    command: `${shellQuote(python)} tests/live/server.py --port ${port} --control-port ${controlPort}`,
    // The panel route exists once the integration has registered it.
    url: `${origin}/matic-map`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
