// A Home Assistant user who is not an administrator cleans, pauses and stops
// from the household view, through Home Assistant to the simulated robot.
import { expect } from "@playwright/test";
import { test } from "./live_robot.mjs";

const admin = (page, message) => page.evaluate((message) => document.querySelector("home-assistant").hass.callWS(message), message);

/** Signs `userId` in as the trusted-network login page does, and returns the tokens the frontend stores. */
async function signIn(request, origin, userId) {
  const post = async (path, options) => {
    const response = await request.post(`${origin}${path}`, options);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const client_id = `${origin}/`;
  const flow = await post("/auth/login_flow", { data: { client_id, handler: ["trusted_networks", null], redirect_uri: client_id } });
  const { result: code } = await post(`/auth/login_flow/${flow.flow_id}`, { data: { client_id, user: userId } });
  const tokens = await post("/auth/token", { form: { client_id, code, grant_type: "authorization_code" } });
  return { ...tokens, hassUrl: origin, clientId: client_id, expires: Date.now() + tokens.expires_in * 1000 };
}

test("a user who is not an administrator pauses, resumes and stops the clean they started", async ({ page, browser, request, robot, baseURL }) => {
  test.setTimeout(120_000);
  await page.goto("/matic-map");
  await expect(page.getByRole("heading", { name: "Matic Map", exact: true })).toBeVisible({ timeout: 30_000 });
  const { user } = await admin(page, { type: "config/auth/create", name: "Household", group_ids: ["system-users"], local_only: true });
  const context = await browser.newContext({ baseURL });
  try {
    const tokens = await signIn(request, baseURL, user.id);
    await context.addInitScript((tokens) => localStorage.setItem("hassTokens", JSON.stringify(tokens)), tokens);
    const household = await context.newPage();
    await household.goto("/matic-map");
    const clean = household.getByRole("button", { name: "Clean everything", exact: true });
    await expect(clean).toBeEnabled({ timeout: 60_000 });
    await expect(household.getByText("Ask a Home Assistant administrator to change plans, photos or robot settings.")).toBeVisible();

    await clean.click();
    const phase = async () => (await robot.state()).phase;
    await expect.poll(phase, { timeout: 30_000 }).toBe("cleaning");
    const bar = household.getByRole("region", { name: "Robot status and action", exact: true });
    const pause = bar.getByRole("button", { name: "Pause", exact: true });
    await expect(pause).toBeEnabled({ timeout: 15_000 });
    await expect(clean).toBeDisabled();
    await pause.click();
    await expect.poll(phase).toBe("paused");
    const resume = bar.getByRole("button", { name: "Resume", exact: true });
    await expect(resume).toBeEnabled({ timeout: 15_000 });
    await resume.click();
    await expect.poll(phase).toBe("cleaning");
    await bar.getByRole("button", { name: "Stop cleaning", exact: true }).click();
    await expect.poll(phase).toBe("returning");
    await robot.step("arrive_at_dock");
    await expect(clean).toBeEnabled({ timeout: 30_000 });
  } finally {
    await context.close();
    // With one user again, the other live tests sign in without choosing.
    await admin(page, { type: "config/auth/delete", user_id: user.id });
  }
});
