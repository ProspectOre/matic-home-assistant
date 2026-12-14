import { html, nothing, svg } from "lit";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";

type Preset = "three" | "photo" | "rooms";

const glyphs = {
  three: svg`<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10"/>`,
  photo: svg`<rect x="2.5" y="3.5" width="19" height="17" rx="3"/>
    <circle cx="8" cy="9" r="1.5"/><path d="m3 17 4-4 3 3 6-6 5.5 5.5"/>`,
  rooms: svg`<path d="M3 3h18v18H3zM11 3v7m0 5v6m0-9h3m4 0h3"/>`,
};

const viewIcon = (kind: Preset) => svg`<svg class="view-icon" viewBox="0 0 24 24"
  aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8"
  stroke-linecap="round" stroke-linejoin="round">${glyphs[kind]}</svg>`;

export function viewPresets(
  state: WorkspaceState,
  t: (key: string, fallback: string) => string,
  intent: (action: WorkspaceIntent) => void,
  close: (event: Event) => void,
  taskView: boolean,
) {
  const choices = [
    ["three", t("map_view_3d", "3D")],
    ["photo", t("v4_view_2d_photo", "2D photo")],
    ["rooms", t("v4_view_2d_rooms", "2D rooms")],
  ] as const;
  const saved = state.homePresentation ?? state;
  const selected = saved.view === "three" ? "three" : saved.appearance;
  const rooms = taskView && state.workflow === "rooms";
  const choose = (choice: Preset, event: Event) => {
    intent({ type: "set-view", view: choice === "three" ? "three" : "top" });
    if (choice !== "three") intent({ type: "set-appearance", appearance: choice });
    close(event);
  };
  return html`<div class="view-presets ms-segmented">
    ${choices.map(([choice, label]) => html`<button class="ms-btn" type="button"
      aria-pressed=${String(selected === choice)}
      aria-label=${choice === "three" && rooms ? t("v4_task_view_2d", "3D view · choose rooms in 2D") : nothing}
      @click=${(event: Event) => choose(choice, event)}>
      ${viewIcon(choice)}
      ${label}
    </button>`)}
  </div>
  ${taskView ? html`<p class="view-hint">${t("v4_view_after_task", "Your view returns when you finish this 2D task.")}</p>` : nothing}`;
}
