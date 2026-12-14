import { expect } from "@playwright/test";

export async function chooseFrequency(schedule, name) {
  const radio = schedule.getByRole("radio", { name, exact: true });
  if (!await radio.isVisible()) await schedule.locator(".frequency-choice > summary").click();
  await radio.click();
  await expect(schedule.locator(".frequency-choice > summary")).toHaveAccessibleName(`Cleaning routine ${name}`);
}
