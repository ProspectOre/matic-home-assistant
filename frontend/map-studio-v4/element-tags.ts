const buildToken = (() => {
  const match = import.meta.url.match(
    /\/matic_robot\/[^/]+-([a-f0-9]{12})\/map-studio-v4(?:\/|$)/u,
  );
  return match?.[1] ?? "dev";
})();
const suffix = buildToken === "dev" ? "" : `-${buildToken}`;

// Home Assistant retains previously registered extra-module URLs. Version
// every custom element so a newer content-addressed module tree cannot be
// shadowed by an older constructor already present in the page registry.
export const MAP_CANVAS_TAG = `matic-map-canvas-v4${suffix}`;
export const PRECISION_CONTROLS_TAG = `matic-precision-controls-v4${suffix}`;
// One element per space, and robot settings, each in its own lazy chunk.
export const HOME_SPACE_TAG = `matic-home-space-v4${suffix}`;
export const PLANS_SPACE_TAG = `matic-plans-space-v4${suffix}`;
export const ACTIVITY_SPACE_TAG = `matic-activity-space-v4${suffix}`;
export const ROBOT_SETTINGS_TAG = `matic-robot-settings-v4${suffix}`;
export const SPACE_TAGS = { home: HOME_SPACE_TAG, plans: PLANS_SPACE_TAG, photos: ACTIVITY_SPACE_TAG, activity: ACTIVITY_SPACE_TAG, robot: ROBOT_SETTINGS_TAG } as const;
export const PLAN_TOOLS_TAG = `matic-map-plan-tools-v4${suffix}`;
export const PLAN_VIEWS_TAG = `matic-map-plan-views-v4${suffix}`;
export const ROOMS_VIEW_TAG = `matic-map-rooms-v4${suffix}`;
export const SHELL_TAG = `matic-map-shell-v4${suffix}`;
export const PANEL_TAG = `matic-map-panel-v0-4-0${suffix}`;
export const ARCHIVE_PANEL_TAG = `matic-archive-panel-v4${suffix}`;
export const ARCHIVE_WORKSPACE_TAG = `matic-archive-workspace-v4${suffix}`;
export const MAP_COMPARISON_TAG = `matic-map-comparison-v4${suffix}`;
