import { html, nothing } from "lit";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { roomSheetOpen } from "./draft-navigation";
import { icon, iconBack } from "./icons";
import type { Translate } from "./plan-copy";

/** The room or custom area whose settings are open, by name. */
const openRoomName = (state: WorkspaceState): string | null => {
  if (!roomSheetOpen(state)) return null;
  const key = state.expandedRoom ?? "";
  if (!key.startsWith("area:")) return state.resources.plans.value?.rooms.find((room) => room.roomId === key)?.name ?? null;
  const id = key.slice("area:".length);
  return state.resources.areas.value?.areas.find((area) => area.id === id)?.name
    ?? state.planDraft.areas.find((area) => area.areaId === id)?.name ?? null;
};

/**
 * The panel's one heading: the open room; else a plan by its own name, with a
 * chip that says it has unsaved changes, or a saved area by its name; else the
 * workflow's `title`.
 */
export const panelTitle = (state: WorkspaceState, title: string, t: Translate) => {
  const room = openRoomName(state);
  if (room !== null) return html`<bdi>${room}</bdi>`;
  if (state.workflow === "areaReview" && state.areaDraft.id !== null) return html`<bdi>${title}</bdi>`;
  if (state.workflow !== "plan" || state.planDraft.id === null) return title;
  return html`${state.planDraft.name.trim() ? html`<bdi>${state.planDraft.name.trim()}</bdi>` : title}${state.planDraft.dirty
    ? html` <span class="ms-chip">${t("v4_plan_unsaved", "Unsaved changes")}</span>` : nothing}`;
};

/**
 * Back from a room's settings to the plan or the room list. Without one open,
 * plan Edit and Choose rooms have none, since Done or Cancel leaves them;
 * undefined means the shell's own Back applies.
 */
export const panelBack = (state: WorkspaceState, intent: (intent: WorkspaceIntent) => void, t: Translate) => {
  const choosing = state.workflow === "rooms";
  if (!choosing && (state.workflow !== "plan" || state.planView !== "edit")) return undefined;
  if (!roomSheetOpen(state)) return nothing;
  const name = choosing ? t("v4_choose_rooms", "Choose rooms")
    : state.planDraft.name.trim() || (state.planDraft.id ? t("v4_edit_plan", "Edit plan") : t("v4_new_plan", "New plan"));
  return html`<button
    class="panel-back ms-btn ms-btn--secondary"
    type="button"
    aria-label=${t("v4_back_to", "Back to {name}", { name })}
    @click=${() => intent({ type: "open-room", roomId: null })}
  >${icon(iconBack, { directional: true })}<span class="ms-btn__label"><bdi>${name}</bdi></span></button>`;
};

/** A room's settings are named by the panel's heading, so the view that opens them moves focus there. */
export const focusPanelTitle = (view: HTMLElement): void => {
  const space = (view.getRootNode() as ShadowRoot).host;
  (space.getRootNode() as ShadowRoot).querySelector<HTMLElement>("#workspace-title")?.focus({ preventScroll: true });
};
