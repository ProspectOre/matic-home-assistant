import { html, nothing } from "lit";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { leavePlanEditor, roomSheetOpen } from "./draft-navigation";
import type { Translate } from "./plan-copy";
import { parentOf } from "./spaces";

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
 * Where Back goes from a page inside its workflow: a room's settings to the
 * plan or the room list, a saved plan's editor to the plan, and a redraw to its
 * area by the area's own name. Anywhere else it goes to the workflow's parent.
 */
export const panelBack = (state: WorkspaceState, t: Translate): { readonly name: string; readonly intent: WorkspaceIntent } | null => {
  const plan = state.planDraft.name.trim() || (state.planDraft.id ? t("v4_edit_plan", "Edit plan") : t("v4_new_plan", "New plan"));
  if (roomSheetOpen(state)) {
    return { name: state.workflow === "rooms" ? t("v4_choose_rooms", "Choose rooms") : plan, intent: { type: "open-room", roomId: null } };
  }
  if (parentOf(state) === "areaReview") {
    return { name: state.areaDraft.name, intent: { type: "select-area", areaId: state.areaDraft.id, workflow: "areaReview" } };
  }
  if (state.workflow !== "plan" || state.planView !== "edit") return null;
  const intent = leavePlanEditor(state);
  return intent.type === "set-plan-view" ? { name: plan, intent } : null;
};

/** A room's settings are named by the panel's heading, so the view that opens them moves focus there. */
export const focusPanelTitle = (view: HTMLElement): void => {
  const space = (view.getRootNode() as ShadowRoot).host;
  (space.getRootNode() as ShadowRoot).querySelector<HTMLElement>("#workspace-title")?.focus({ preventScroll: true });
};
