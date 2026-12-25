// Drives Photos into each photo trip state for the walkthrough stage, the
// way a person would: choose a spot, add more, then turn the camera or start
// the trip. The fixture backend answers the tour
// (activity-fixtures.ts). Selectors avoid text, so pseudo-language cells
// reach the same states.

export const PHOTO_TOUR_SCENARIOS = [
  "photos-tour-setup",
  "photos-tour-adjust",
  "photos-tour-running",
  "photos-tour-done",
  "photos-tour-error",
] as const;

export type PhotoTourScenario = (typeof PHOTO_TOUR_SCENARIOS)[number];

/** The rooms each staged tour visits, in order, by their synthetic names. */
const ROUTE: Readonly<Record<PhotoTourScenario, readonly string[]>> = {
  "photos-tour-setup": ["Kitchen", "Living room", "Office"],
  "photos-tour-adjust": ["Kitchen"],
  "photos-tour-running": ["Office", "Kitchen", "Living room"],
  "photos-tour-done": ["Office", "Kitchen"],
  "photos-tour-error": ["Kitchen"],
};

/** What each staged tour waits for before the frame reports ready. */
const READY: Readonly<Record<PhotoTourScenario, string>> = {
  "photos-tour-setup": ".spots li:nth-child(3)",
  "photos-tour-adjust": ".angle",
  "photos-tour-running": ".live li.saved",
  "photos-tour-done": ".result",
  "photos-tour-error": '.notice[data-tone="error"]',
};

const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Returns a problem to report, or null once the state is on screen. */
export async function stagePhotoTour(
  scenario: PhotoTourScenario,
  find: <T extends Element>(selector: string) => T | null,
): Promise<string | null> {
  let actions: HTMLElement | null = null;
  for (let attempt = 0; attempt < 100 && !actions?.shadowRoot?.querySelector(".row .ms-btn--primary"); attempt += 1) {
    actions = find<HTMLElement>("matic-photo-actions-v4");
    await pause();
  }
  const root = actions?.shadowRoot;
  if (!actions || !root) return "Photos did not offer a spot.";
  const step = async (selector: string) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const element = root.querySelector<HTMLElement>(selector);
      if (element) return element;
      await pause();
    }
    return null;
  };
  root.querySelector<HTMLButtonElement>(".row .ms-btn--primary")?.click();
  for (const room of ROUTE[scenario]) {
    root.querySelector<HTMLButtonElement>(".add")?.click();
    const picker = await step(".pick") as HTMLSelectElement | null;
    const option = picker && [...picker.options].find((item) => item.text === room);
    if (!option) return `The trip did not offer ${room}.`;
    picker!.value = option.value;
    picker!.dispatchEvent(new Event("change"));
    await pause();
  }
  if (scenario === "photos-tour-adjust") {
    (await step(".angle button"))?.click();
  } else if (scenario !== "photos-tour-setup") {
    (await step(".footer .ms-btn--primary"))?.click();
  }
  // A running tour reports progress on its next read, about 3 seconds in.
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (root.querySelector(READY[scenario])) return null;
    await pause();
  }
  return `The ${scenario} state did not appear.`;
}
