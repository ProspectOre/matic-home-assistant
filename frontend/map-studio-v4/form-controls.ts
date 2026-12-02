import { css } from "lit";
import { switchStyles } from "./switch-styles";

// The switch row, the checkbox and the labelled field: workflow controls, so the lazy
// views carry them and startup does not. The select skin lives in controls.ts
// because the shell's robot and floor selects need it at startup.
export const formControls = css`
${switchStyles}
/* Child combinator, not descendant: .ms-field wraps a label and ITS
   control. A descendant selector at (0,1,1) also matched inputs nested
   inside composite controls -- precision-controls' .stepper > .number >
   input -- and beat that component's own input { border: 0; background:
   transparent } at (0,0,1), painting a second border and background
   inside a wrapper that already had them, forcing 44px onto the inner
   input, and drawing a second focus ring over .number:focus-within. */
.ms-field > input, .ms-select {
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
.ms-field > input:focus-visible, .ms-select:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 1px; border-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-field > input:disabled, .ms-select:disabled { color: var(--ms-text-disabled); cursor: default; }
/* One chevron, drawn as a single gradient in the text colour so it follows the
   theme; it sits at the end edge and moves to the start edge under RTL. */
.ms-select { appearance: none; padding-inline-end: 2rem; background-image: conic-gradient(from -45deg at 50% 100%, currentColor 90deg, transparent 0); background-repeat: no-repeat; background-size: 0.625rem 0.625rem; background-position: calc(100% - var(--ms-space-3)) 50%; text-overflow: ellipsis; }
.ms-select:dir(rtl) { background-position: var(--ms-space-3) 50%; }
.ms-field { display: grid; gap: var(--ms-space-1); color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
.ms-check { display: flex; gap: var(--ms-space-3); align-items: center; min-inline-size: 0; min-block-size: var(--ms-control); padding: var(--ms-space-2) var(--ms-space-3); cursor: pointer; }
.ms-check input { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); cursor: pointer; }
.ms-check input[aria-disabled="true"] { cursor: not-allowed; }
/* A held row reads in the disabled colour, as a demoted card does. */
.ms-check:has(input[aria-disabled="true"]) :is(bdi, small) { color: var(--ms-text-disabled); }
@media (forced-colors: active) {
.ms-field > input, .ms-select { border-color: ButtonBorder; }
/* Forced colours drop the gradient chevron, so the select draws its native arrow. */
.ms-select { appearance: auto; background-image: none; }
}
/* .ms-range: 44 px tall, no UA margin (MS-RESP-09), the indicator colour. */
.ms-range { display: block; inline-size: 100%; min-block-size: var(--ms-control); margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-range:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
`;
