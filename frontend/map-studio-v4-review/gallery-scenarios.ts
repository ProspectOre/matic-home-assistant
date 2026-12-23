import type { DialogKind, WorkspaceNotice } from "../map-studio-v4/contracts";

export type GalleryScenario =
  | "ready"
  | "wifi-survey"
  | "cleaning"
  | "cleaning-live-queue"
  | "cleaning-area-queue"
  | "cleaning-between-rooms"
  | "cleaning-progress"
  | "cleaning-no-progress"
  | "paused"
  | "returning"
  | "recharging"
  | "rooms"
  | "draw"
  | "draw-points"
  | "draw-saved"
  | "draw-redraw"
  | "history"
  | "history-floors"
  | "history-detail"
  | "history-comparison"
  | "history-comparison-changed"
  | "history-comparison-same"
  | "activity-empty"
  | "activity-access"
  | "photos"
  | "photos-empty"
  | "photos-access"
  | "photos-tour-setup"
  | "photos-tour-adjust"
  | "photos-tour-running"
  | "photos-tour-done"
  | "photos-tour-error"
  | "robot-storage"
  | "robot-map-details"
  | "transition"
  | "problem"
  | "ha-offline"
  | "robot-offline"
  | "household"
  | "household-cleaning"
  | "household-paused"
  | "household-map-off"
  | "household-plan-running"
  | "household-areas-running"
  | "empty"
  | "unsupported"
  | "multi-robot"
  | "plans"
  | "house-plans"
  | "house-plan-run"
  | "house-plan-edit"
  | "house-plan-running"
  | "plan-saved-intelligent"
  | "plan-saved-ordered"
  | "plan-run-paused"
  | "plan-run-blocked"
  | "plan-run-room-missing"
  | "plan-edit-ordered"
  | "plan-new"
  | "plan-dirty"
  | "plan-cadence-shared"
  | "plan-cadence-blocked"
  | "plan-schedule-conflict"
  | "plan-schedule-available"
  | "plan-schedule-joining"
  | "plan-legacy-oversized"
  | "area-review-new"
  | "area-review-saved"
  | "area-review-rebind"
  | "area-review-stale"
  | "robot"
  | "runs"
  | "full-map"
  | "full-map-cleaning"
  | "full-map-locating"
  | "starting"
  | "starting-command"
  | "stopping"
  | "stopping-command"
  | "task-in-progress"
  | "map-unavailable"
  | "map-unavailable-retained"
  | "map-limited"
  | "room-limit"
  | "rooms-ready"
  | "rooms-busy"
  | "rooms-room-sheet"
  | "rooms-failed"
  | "rooms-empty"
  | "home-room-card"
  | "home-daily-summary"
  | "home-plan-due"
  | "home-plan-paused"
  | "home-plan-blocked"
  | "home-plan-due-full"
  | "home-shortcuts"
  | "home-unpinned"
  | "home-shortcut-blocked"
  | "home-shortcut-running"
  | "home-pins-error"
  | "areas-list"
  | "areas-list-focus"
  | "areas-empty"
  | "areas-stale"
  | "plan-run-areas"
  | "plan-run-areas-only"
  | "plan-edit-areas"
  | "plan-edit-areas-rotation"
  | "plan-edit-area-stale"
  | "plan-edit-smart-stop"
  | "plan-edit-room-sheet"
  | "plan-edit-loading"
  | "plan-edit-area-sheet"
  | "plan-run-smart-stop"
  | "areas-in-plans"
  | "area-delete-refused"
  | "home-shortcut-areas"
  | "plans-empty"
  | "runs-empty"
  | "robot-from-plans"
  | "robot-robots"
  | "robot-unavailable"
  | "robot-tiptoe-off"
  | "robot-tiptoe-active"
  | "robot-tiptoe-saving"
  | "robot-tiptoe-unconfirmed"
  | "robot-tiptoe-restoring"
  | "home-tiptoe-active"
  | "robot-child-lock-on"
  | "robot-bag-full"
  | "robot-bag-missing";

export const GALLERY_SCENARIOS: readonly GalleryScenario[] = [
  "ready",
  "wifi-survey",
  "cleaning",
  "cleaning-live-queue",
  "cleaning-area-queue",
  "cleaning-between-rooms",
  "cleaning-progress",
  "cleaning-no-progress",
  "paused",
  "returning",
  "recharging",
  "rooms",
  "draw",
  "history",
  "history-floors",
  "history-detail",
  "history-comparison",
  "history-comparison-changed",
  "history-comparison-same",
  "activity-empty",
  "activity-access",
  "photos",
  "photos-empty",
  "photos-access",
  "photos-tour-setup",
  "photos-tour-adjust",
  "photos-tour-running",
  "photos-tour-done",
  "photos-tour-error",
  "robot-storage",
  "robot-map-details",
  "transition",
  "problem",
  "ha-offline",
  "robot-offline",
  "household",
  "household-cleaning",
  "household-paused",
  "household-map-off",
  "household-plan-running",
  "household-areas-running",
  "empty",
  "unsupported",
  "multi-robot",
  "plans",
  "house-plans",
  "house-plan-run",
  "house-plan-edit",
  "house-plan-running",
  "plan-saved-intelligent",
  "plan-saved-ordered",
  "plan-run-paused",
  "plan-run-blocked",
  "plan-run-room-missing",
  "plan-edit-ordered",
  "plan-new",
  "plan-dirty",
  "plan-cadence-shared",
  "plan-cadence-blocked",
  "plan-schedule-conflict",
  "plan-schedule-available",
  "plan-schedule-joining",
  "plan-legacy-oversized",
  "draw-points",
  "draw-saved",
  "draw-redraw",
  "area-review-new",
  "area-review-saved",
  "area-review-rebind",
  "area-review-stale",
  "robot",
  "runs",
  "full-map",
  "full-map-cleaning",
  "full-map-locating",
  "starting",
  "starting-command",
  "stopping",
  "stopping-command",
  "task-in-progress",
  "map-unavailable",
  "map-unavailable-retained",
  "map-limited",
  "room-limit",
  "rooms-ready",
  "rooms-busy",
  "rooms-room-sheet",
  "rooms-failed",
  "rooms-empty",
  "home-room-card",
  "home-daily-summary",
  "home-plan-due",
  "home-plan-paused",
  "home-plan-blocked",
  "home-plan-due-full",
  "home-shortcuts",
  "home-unpinned",
  "home-shortcut-blocked",
  "home-shortcut-running",
  "home-pins-error",
  "areas-list",
  "areas-list-focus",
  "areas-empty",
  "areas-stale",
  "plan-run-areas",
  "plan-run-areas-only",
  "plan-edit-areas",
  "plan-edit-areas-rotation",
  "plan-edit-area-stale",
  "plan-edit-smart-stop",
  "plan-edit-room-sheet",
  "plan-edit-loading",
  "plan-edit-area-sheet",
  "plan-run-smart-stop",
  "areas-in-plans",
  "area-delete-refused",
  "home-shortcut-areas",
  "plans-empty",
  "runs-empty",
  "robot-from-plans",
  "robot-robots",
  "robot-unavailable",
  "robot-tiptoe-off",
  "robot-tiptoe-active",
  "robot-tiptoe-saving",
  "robot-tiptoe-unconfirmed",
  "robot-tiptoe-restoring",
  "home-tiptoe-active",
  "robot-child-lock-on",
  "robot-bag-full",
  "robot-bag-missing",
];

/** Every dialog the shell can show; the UX audit captures each one. */
export const GALLERY_DIALOGS: readonly DialogKind[] = [
  "discardDraft",
  "confirmDeletePlan",
  "confirmDeleteArea",
  "confirmResetCadence",
];

/** Every notice tone the workflow panels render. */
export const GALLERY_NOTICE_TONES: readonly WorkspaceNotice["tone"][] = [
  "info",
  "success",
  "warning",
  "error",
];
