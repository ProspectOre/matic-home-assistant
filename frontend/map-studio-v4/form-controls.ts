import { css } from "lit";
import { switchStyles } from "./switch-styles";

// The switch row, the checkbox and the labelled field: workflow controls, so the lazy
// views carry them and startup does not. The select skin lives in controls.ts
// because the shell's robot and floor selects need it at startup.
export const formControls = css`
${switchStyles}
.ms-field > input {
--ms-local: var(--ms-surface-card);
inline-size: 100%;
min-block-size: var(--ms-control);
padding-inline: var(--ms-space-3);
border: 1px solid var(--ms-line-strong);
border-radius: var(--ms-radius-sm);
color: var(--ms-text);
background: var(--ms-local);
font: var(--ms-t-meta);
}
.ms-field > input:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 1px; border-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-field > input:disabled { color: var(--ms-text-disabled); cursor: default; }
.ms-field { display: grid; gap: var(--ms-space-1); color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
.ms-check { display: flex; gap: var(--ms-space-3); align-items: center; min-inline-size: 0; min-block-size: var(--ms-control); padding: var(--ms-space-2) var(--ms-space-3); cursor: pointer; }
.ms-check input { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); cursor: pointer; }
.ms-check input[aria-disabled="true"] { cursor: not-allowed; }
/* A held row reads in the disabled colour, as a demoted card does. */
.ms-check:has(input[aria-disabled="true"]) :is(bdi, small) { color: var(--ms-text-disabled); }
.stop-adjust { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: var(--ms-space-2); }
.stop-adjust .ms-range { min-inline-size: 0; padding: 0; touch-action: pan-y; }
.stop-adjust .ms-btn { font-size: 1.25rem; padding: 0; }
.room-stop { min-inline-size: 0; }
.stop-title #stop-scope { display: inline; margin-inline-start: var(--ms-space-1); }
.stop-outcomes { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: var(--ms-space-1) var(--ms-space-2); }
.stop-outcomes .ms-num { color: var(--ms-text); font-weight: var(--ms-w-medium); }
.stop-unknown { grid-column: 1 / -1; }
.room-stop .ms-meta { margin: 0; overflow-wrap: anywhere; }
/* .ms-range: 44 px tall, no UA margin (MS-RESP-09), the indicator colour. */
.ms-range { display: block; inline-size: 100%; min-block-size: var(--ms-control); margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-range:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
@media (forced-colors: active) { .ms-field > input { border-color: ButtonBorder; } }
`;
