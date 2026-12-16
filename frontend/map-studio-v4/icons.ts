/*! Material Design Icons geometry: Apache-2.0. Original robot and tilt geometry: MIT. */
import { html, type TemplateResult } from "lit";
import {
  mdiAlert,
  mdiAlertCircle,
  mdiArrowLeft,
  mdiCheck,
  mdiChevronDown,
  mdiChevronRight,
  mdiChevronUp,
  mdiClose,
  mdiFullscreen,
  mdiFullscreenExit,
  mdiHelpCircleOutline,
  mdiHistory,
  mdiHomeOutline,
  mdiViewGridOutline,
  mdiInformationOutline,
  mdiLayersOutline,
  mdiTune,
  mdiPlaylistCheck,
  mdiRotate360,
  mdiShapePolygonPlus,
} from "@mdi/js";

// Re-exported one const at a time rather than as a lookup object: esbuild drops
// unreferenced top-level bindings but keeps every property of an object
// literal, so a map would ship all of them.
//
// Sourced from @mdi/js at build time instead of pasted here, so the geometry is
// the canonical shape and a typo cannot silently render a wrong glyph. The
// dependency is dev-only; the bundle inlines just the paths named above.
export const iconBack = mdiArrowLeft;
export const iconSettings = mdiTune;
export const iconFullMap = mdiFullscreen;
export const iconExitFullMap = mdiFullscreenExit;
export const iconChevronRight = mdiChevronRight;
export const iconChevronUp = mdiChevronUp;
export const iconChevronDown = mdiChevronDown;
// A tilted plane distinguishes camera pitch from the sheet's resize chevrons.
const plane = "M5 14H8L5 20H19L16 14H19L22 22H2Z";
export const iconTiltUp = plane + "M11 16V6L7 10L5.5 8.5L12 2L18.5 8.5L17 10L13 6V16Z";
export const iconTiltDown = plane + "M11 2H13V12L17 8L18.5 9.5L12 16L5.5 9.5L7 8L11 12Z";
// A compass needle: the filled point turns with the map's heading.
export const iconCompass = "M12 2L17 12H7ZM7 12H17L12 22ZM9.5 13.5L12 18.5L14.5 13.5Z";
export const iconHelp = mdiHelpCircleOutline;
export const iconMapOptions = mdiLayersOutline;
export const iconOrbit = mdiRotate360;
export const iconDone = mdiCheck;
export const iconNewArea = mdiShapePolygonPlus;
export const iconHistory = mdiHistory;
export const iconHome = mdiHomeOutline;
export const iconRooms = mdiViewGridOutline;
export const iconPlan = mdiPlaylistCheck;
export const iconDiagnostics = mdiInformationOutline;
export { iconRobot } from "./robot-icon";
export const iconClose = mdiClose;
// Notice tones: info reuses iconDiagnostics.
export const iconNoticeSuccess = mdiCheck;
export const iconNoticeWarning = mdiAlert;
export const iconNoticeError = mdiAlertCircle;

// Sized by CSS (.ms-icon), never by width/height attributes -- an SVG geometry
// attribute cannot take rem units. `d` is bound, so Lit prepares one template
// and only swaps the attribute however many icons the tree contains.
// A directional icon (Undo, Redo, Back) mirrors under RTL.
export const icon = (path: string, options?: { readonly directional?: boolean }): TemplateResult => html`<svg
  class=${options?.directional ? "ms-icon ms-icon--dir" : "ms-icon"}
  viewBox="0 0 24 24"
  fill="currentColor"
  aria-hidden="true"
  focusable="false"
><path d=${path}></path></svg>`;
