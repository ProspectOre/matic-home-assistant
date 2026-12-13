import { html, nothing, svg } from "lit";
import { icon, iconDone } from "./icons";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";

type Preset = "three" | "photo" | "rooms";

// The same schematic floor in each view. These samples never read the user's map.
const preview = (kind: Preset) => {
  const rooms = kind === "rooms";
  const raised = kind === "three";
  return svg`<svg viewBox="0 0 88 42" aria-hidden="true" focusable="false" class="view-sample">
    <g transform=${raised ? "matrix(.81 .22 -.56 .42 20 1)" : "translate(10 3)"}>
      ${raised ? svg`<path d="M0 0h68v36l-7 13H-7V13Z" fill="#657987"/>` : nothing}
      <path fill=${rooms ? "#8bb9e5" : "#cfb59a"} d="M0 0h36v36H0z"/>
      <path fill=${rooms ? "#efb475" : "#e5d5bb"} d="M36 0h32v20H36z"/>
      <path fill=${rooms ? "#98cfb8" : "#b1c2bf"} d="M36 20h32v16H36z"/>
      ${rooms ? nothing : svg`<path d="M3 4h7v16H3zm41 0h15v8H44z" fill="#fcf6e7"/>
        <path d="M13 6h16v20H13z" fill="#a78268"/><path d="M16 9h10v14H16z" fill="#dbbf9e"/>
        <path d="M43 26h18" stroke="#7a9496" stroke-width="4" stroke-dasharray="4 3"/>`}
      <path stroke="#425867" stroke-width="2" fill="none" d="M0 0h68v36H0zM36 0v18m0 10v8m0-16h10m10 0h12"/>
      ${raised ? svg`<path d="M0 0h68v36M36 1v18m3 1h9m9 0h12" fill="none" stroke="#f8f2e5" stroke-width="4"/>` : nothing}
    </g>
  </svg>`;
};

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
  return html`<div class="view-presets">
    ${choices.map(([choice, label]) => html`<button class="ms-btn" type="button"
      aria-pressed=${String(selected === choice)}
      aria-label=${choice === "three" && rooms ? t("v4_task_view_2d", "3D view · choose rooms in 2D") : nothing}
      @click=${(event: Event) => choose(choice, event)}>
      ${preview(choice)}
      ${label}
      ${selected === choice ? icon(iconDone) : nothing}
    </button>`)}
  </div>
  ${taskView ? html`<p class="view-hint">${t("v4_view_after_task", "Your view returns when you finish this 2D task.")}</p>` : nothing}`;
}
