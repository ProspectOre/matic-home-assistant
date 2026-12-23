// The simulated robot a live test moves, and Matic Map's own view of it.
import { expect, test as baseTest } from "@playwright/test";

export const test = baseTest.extend({
  robot: async ({ request }, use, testInfo) => {
    const controlURL = testInfo.project.metadata.liveSimulatorControlURL;
    if (typeof controlURL !== "string") {
      throw new Error("The live simulator control URL is missing from the Playwright project");
    }
    await use({
      step: async (name) => {
        const response = await request.post(`${controlURL}/step/${name}`);
        expect(response.ok()).toBe(true);
      },
      state: async () => {
        const response = await request.get(`${controlURL}/state`);
        expect(response.ok()).toBe(true);
        return response.json();
      },
    });
  },
});

export async function workspaceState(page) {
  return page.evaluate(() => {
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (typeof element.getWorkspaceSnapshot === "function") return element.getWorkspaceSnapshot();
        if (element.shadowRoot) {
          const value = visit(element.shadowRoot);
          if (value) return value;
        }
      }
      return null;
    };
    return visit(document);
  });
}
