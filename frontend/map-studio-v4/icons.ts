/*! Material Design Icons geometry: Apache-2.0. Original robot, gear and tilt geometry: MIT. */
import { html, type TemplateResult } from "lit";
import {
  mdiAlert,
  mdiAlertCircle,
  mdiArrowLeft,
  mdiCheck,
  mdiCheckCircle,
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
  mdiInformation,
  mdiLayersOutline,
  mdiPlaylistCheck,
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
// A six-tooth gear drawn with few points: Material's costs the startup bundle 300 bytes more.
export const iconSettings = "M9.9,5.1L10.2,2.2L13.8,2.2L14.1,5.1A7.2,7.2 0 0,1 16.9,6.7L19.6,5.5L21.4,8.7L19,10.4A7.2,7.2 0 0,1 19,13.6L21.4,15.3L19.6,18.5L16.9,17.3A7.2,7.2 0 0,1 14.1,18.9L13.8,21.8L10.2,21.8L9.9,18.9A7.2,7.2 0 0,1 7.1,17.3L4.4,18.5L2.6,15.3L5,13.6A7.2,7.2 0 0,1 5,10.4L2.6,8.7L4.4,5.5L7.1,6.7A7.2,7.2 0 0,1 9.9,5.1ZM12,8.5A3.5,3.5 0 0,0 12,15.5A3.5,3.5 0 0,0 12,8.5Z";
export const iconFullMap = mdiFullscreen;
export const iconExitFullMap = mdiFullscreenExit;
export const iconChevronRight = mdiChevronRight;
export const iconChevronUp = mdiChevronUp;
export const iconChevronDown = mdiChevronDown;
export const iconHelp = mdiHelpCircleOutline;
export const iconMapOptions = mdiLayersOutline;
export const iconDone = mdiCheck;
export const iconNewArea = mdiShapePolygonPlus;
export const iconHistory = mdiHistory;
export const iconHome = mdiHomeOutline;
export const iconRooms = mdiViewGridOutline;
export const iconPlan = mdiPlaylistCheck;
export { iconRobot } from "./robot-icon";
export const iconClose = mdiClose;
// One filled shape per tone, so a tone never rests on its color alone.
export const iconNoticeInfo = mdiInformation;
export const iconNoticeSuccess = mdiCheckCircle;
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
