import { css } from "lit";
import { switchStyles } from "./switch-styles";

// The switch row and the labelled field: workflow controls, so the lazy
// views carry them and startup does not. The select skin lives in controls.ts
// because the shell's robot and floor selects need it at startup.
export const formControls = css`
${switchStyles}
.ms-field { display: grid; gap: var(--ms-space-1); color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
/* .ms-range: 44 px tall, no UA margin (MS-RESP-09), the indicator colour. */
.ms-range { display: block; inline-size: 100%; min-block-size: var(--ms-control); margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-range:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
`;
