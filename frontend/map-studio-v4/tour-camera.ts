import { css } from "lit";

export type Pose = { x: number; y: number; heading: number; map_session_key: string };
export type Stop = { room: string; pose?: Pose; look_around?: number } | { viewpoint: string; look_around: number };

/** How far one arrow key moves a spot, in metres. */
export const NUDGE = 0.05;

export const cameraStyles = css`
  .adjust { background:var(--ms-surface-card); border-radius:var(--ms-radius-md); padding:.75rem }
  .adjust .row { gap:.375rem }
  .adjust input { min-inline-size:0; max-inline-size:100%; accent-color:var(--ms-accent) }
  .adjust input[type=range] { flex:1; min-block-size:var(--ms-control) }
  .adjust input[type=text] { inline-size:100%; border:1px solid var(--ms-line); padding:.6rem; border-radius:var(--ms-radius-sm); background:var(--ms-surface-sunken) }
  .adjust .ms-btn { padding-inline:.625rem }
  .route .handle { touch-action:none; cursor:grab; color:inherit; font:inherit; border:0; background:transparent; padding:0 .25rem; min-block-size:var(--ms-control) }
  .route .handle:active { color:var(--ms-accent) }
  .tour .route-toggle { flex:none; padding-inline:.5rem; gap:.375rem; background:transparent }
`;
