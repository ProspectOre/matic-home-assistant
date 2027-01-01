import type { Workflow, WorkspaceIntent, WorkspaceState } from "./contracts";

/** The panel's four places (DESIGN.md#one-map-four-tabs). */
export type Space = "home" | "plans" | "photos" | "activity";

export const SPACE_ROOT: Readonly<Record<Space, Workflow>> = { home: "none", plans: "plans", photos: "photos", activity: "runs" };

const SPACE: Readonly<Record<Exclude<Workflow, "robot">, Space>> = {
  none: "home",
  rooms: "home",
  plans: "plans",
  plan: "plans",
  areas: "plans",
  draw: "plans",
  areaReview: "plans",
  runs: "activity",
  photos: "photos",
  history: "activity",
};

/** Robot settings are not a place: they belong to the space they were opened from. */
export const spaceOf = (workflow: Workflow, state: Pick<WorkspaceState, "robotReturn">): Space =>
  workflow === "robot" ? state.robotReturn : SPACE[workflow];

const isAreaPage = (workflow: Workflow): boolean =>
  workflow === "areas" || workflow === "draw" || workflow === "areaReview";

/** The tab that opened the current view. Home and Plans open the same area pages. */
export const activeSpace = (state: WorkspaceState): Space =>
  isAreaPage(state.workflow)
    ? state.areaOrigin : spaceOf(state.workflow, state);

/** The one Back rule for Back, Escape and browser Back: the workflow's parent, or null at a space's root. */
export const parentOf = (state: WorkspaceState): Workflow | null => {
  switch (state.workflow) {
    case "rooms": return "none";
    case "plan": return state.planOrigin === "home" ? "none" : state.planOrigin;
    case "areas": return state.areaOrigin === "home" ? "none" : "plans";
    // A new area is drawn, then reviewed; a saved one is redrawn from its review.
    case "draw":
    case "areaReview":
      if (state.areaDraft.id !== null && state.workflow === "draw") return "areaReview";
      if (state.areaDraft.id === null && state.workflow === "areaReview") return "draw";
      return state.areaFromList ? "areas" : "none";
    case "photos": return state.photoFromActivity ? "runs" : null;
    case "history": return state.floorOrigin ?? "runs";
    case "robot": return spacePlace(state, state.robotReturn);
    default: return null;
  }
};

/**
 * Where a space opens: where it is, or the place it was left at. A new plan
 * has no Run view to come back to (leaving resets the view to Run), so its
 * space opens at the picker. Home and Plans share one drawing, so a space
 * whose area page the other has since opened starts at its first page.
 */
export const spacePlace = (state: WorkspaceState, space: Space): Workflow => {
  if (state.workflow !== "robot" && activeSpace(state) === space) return state.workflow;
  const place = state.places[space];
  return (place === "plan" && state.planDraft.id === null) || (isAreaPage(place) && state.areaOrigin !== space) ? SPACE_ROOT[space] : place;
};

/** The workflow an intent of this module moves to. */
export const spaceTarget = (
  state: WorkspaceState,
  intent: Extract<WorkspaceIntent, { type: "open-space" | "open-robot-settings" | "open-run" }>,
): Workflow => intent.type === "open-space"
  // Its own tab leaves a page for the space's root.
  ? state.workflow !== "robot" && activeSpace(state) === intent.space ? SPACE_ROOT[intent.space] : spacePlace(state, intent.space)
  : intent.type === "open-run" ? "runs" : "robot";

/** A room selection is a temporary draft; leaving it for Home discards it. */
export const clearRoomSelectionOnHomeExit = (before: WorkspaceState, next: WorkspaceState): WorkspaceState => {
  if (before.workflow !== "rooms" || next.workflow !== "none"
    || (!next.selection.roomIds.length && !next.selection.roomSettings.length)) return next;
  return {
    ...next,
    selection: { ...next.selection, roomIds: [], roomSettings: [] },
    manualRoomPreview: { status: "idle", value: null, problem: null },
  };
};

/**
 * The rules every reduction ends with. Saved maps can be viewed in Map history
 * or alongside a recorded cleaning trail. Leaving them returns to the live floor; the map shown
 * stays unverified until the effects load the live one (EffectController).
 * Each space remembers the last workflow open in it, and robot settings
 * remember the space they were opened from, and a linked run is forgotten
 * once Cleaning history closes. A new robot or user
 * (EffectController's context reset starts a new generation) records no
 * place: its reset starts every space at its root. Nothing changed keeps the
 * same state.
 */
export const settleSpaces = (before: WorkspaceState, next: WorkspaceState): WorkspaceState => {
  if (next === before) return next;
  // Global floor previews return to the tab that opened them.
  if (next.workflow === "history" && before.workflow !== "history") {
    next = { ...next, floorOrigin: next.selection.floorId !== before.selection.floorId
      ? SPACE_ROOT[activeSpace(before)] : "runs" };
  }
  // A run link (space-link.ts) opens its row once: leaving Cleaning history forgets it.
  const linked: WorkspaceState = next.workflow !== "runs" && next.selection.runId
    ? { ...next, selection: { ...next.selection, runId: null } } : next;
  // A past clean's trail goes with the clean that names it (run-history.ts), also one still loading. The live trail is a layer.
  const shown: WorkspaceState = linked.workflow !== "runs" && linked.trail && linked.trail.id !== "live"
    ? { ...linked, trail: null } : linked;
  const viewingSaved = shown.workflow === "history"
    || (shown.workflow === "runs" && before.workflow === "runs");
  const live: WorkspaceState = !viewingSaved && (shown.dataMode === "history" || shown.comparisonActive)
    ? { ...shown, dataMode: "live", comparisonActive: false, coherence: "verifying",
      selection: { ...shown.selection, floorId: "current", historyId: null } }
    : shown;
  const entered = live.workflow === "robot" && before.workflow !== "robot" && live.robotReturn !== activeSpace(before)
    ? { ...live, robotReturn: activeSpace(before) }
    : live;
  const state = clearRoomSelectionOnHomeExit(before, entered);
  if (next.generation !== before.generation) return state;
  // The space left keeps the workflow it was left at; the space entered, the one opened.
  const places = [before, state].reduce((held, view) => {
    const space = activeSpace(view);
    return view.workflow === "robot" || view.workflow === "history" || held[space] === view.workflow ? held : { ...held, [space]: view.workflow };
  }, state.places);
  return places === state.places ? state : { ...state, places };
};
