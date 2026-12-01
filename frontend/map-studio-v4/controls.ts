import { css } from "lit";

// The control primitives. Five patterns replace the nine independent button
// styles that were spread across shell, map-canvas, workflow-panel,
// precision-controls and panel.
//
// These are CSS classes on native elements, not a <matic-button>, for three
// reasons in order of weight:
//
// 1. The contrast test does getComputedStyle(el.closest("button, select")),
//    and closest() stops at a shadow root. Slotting content into a custom
//    element makes that return null and the test throws rather than fails.
// 2. gesture-controller's isInteractiveControl matches on the event target's
//    closest("button, input, select, ..."). A pointerdown inside a custom
//    element's shadow root retargets to the host, which matches none of them,
//    so every press on a map control would start a paint stroke instead.
// 3. Native <button> already gives keyboard activation, :focus-visible,
//    disabled semantics and form participation.
//
// Every rule that paints a background sets --ms-local alongside it, so the
// surface-relative mixes below resolve against the surface actually behind
// them. See tokens.ts for why that cannot be a token.
export const controls = css`
.ms-btn, .ms-row {
border: 1px solid transparent;
color: var(--ms-text);
background: transparent;
cursor: pointer;
-webkit-tap-highlight-color: transparent;
transition: background-color var(--ms-d1) var(--ms-ease-out), border-color var(--ms-d1) var(--ms-ease-out), color var(--ms-d1) var(--ms-ease-out);
}
.ms-btn:focus-visible, .ms-row:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
.ms-btn:disabled, .ms-row:disabled, .ms-btn[aria-disabled="true"], .ms-row[aria-disabled="true"] {
cursor: default;
color: var(--ms-text-disabled);
border-color: var(--ms-line);
background: transparent;
box-shadow: none;
}
.ms-btn {
display: inline-flex;
align-items: center;
justify-content: center;
gap: var(--ms-space-2);
min-inline-size: var(--ms-control);
min-block-size: var(--ms-control);
padding-inline: var(--ms-space-3);
border-radius: var(--ms-radius-sm);
font: var(--ms-t-meta); font-weight: var(--ms-w-medium);
white-space: nowrap;
}
.ms-btn--sm { min-inline-size: var(--ms-control-sm); min-block-size: var(--ms-control-sm); padding-inline: var(--ms-space-2); font: var(--ms-t-meta); }
.ms-btn--lg { min-block-size: var(--ms-control-lg); font: var(--ms-t-body); }
.ms-btn--block { inline-size: 100%; white-space: normal; }

.ms-btn--icon { padding-inline: 0; inline-size: var(--ms-control); }
.ms-btn--primary { --ms-local: var(--ms-resolved-accent-fill, var(--ms-accent)); color: var(--ms-resolved-on-accent-fill, var(--ms-on-accent)); background: var(--ms-local); box-shadow: var(--ms-shadow-1); }
.ms-btn--secondary { --ms-local: var(--ms-surface-card); border-color: var(--ms-line-strong); background: var(--ms-local); }
.ms-btn--danger { color: color-mix(in srgb, var(--ms-danger) 82%, var(--ms-text)); border-color: currentColor; }
.ms-btn--primary.ms-btn--danger { --ms-local: var(--ms-resolved-danger-fill, var(--ms-danger)); color: var(--ms-resolved-on-danger-fill, var(--ms-on-accent)); border-color: transparent; }
@media (hover: hover) {
.ms-btn:hover:not(:disabled):not([aria-disabled="true"]) { background: color-mix(in srgb, var(--ms-text) 7%, var(--ms-local)); }
.ms-btn--danger:hover:not(:disabled):not([aria-disabled="true"]) { background: color-mix(in srgb, var(--ms-danger) 10%, var(--ms-local)); }
.ms-btn--primary:hover:not(:disabled):not([aria-disabled="true"]) { background: color-mix(in srgb, var(--ms-local) 86%, rgb(from currentColor calc(255 - r) calc(255 - g) calc(255 - b))); }
}
.ms-btn:active:not(:disabled):not([aria-disabled="true"]) { background: color-mix(in srgb, var(--ms-text) 14%, var(--ms-local)); }
.ms-btn--primary:active:not(:disabled):not([aria-disabled="true"]) { background: color-mix(in srgb, var(--ms-local) 74%, rgb(from currentColor calc(255 - r) calc(255 - g) calc(255 - b))); box-shadow: none; }
.ms-btn[aria-pressed="true"] {
color: var(--ms-text);
background: color-mix(in srgb, var(--ms-accent) 12%, var(--ms-local));
border-color: var(--ms-resolved-indicator, var(--ms-accent));
}
@media (hover: hover) {
.ms-btn[aria-pressed="true"]:hover { background: color-mix(in srgb, var(--ms-accent) 20%, var(--ms-local)); }
}
.ms-cluster { display: flex; gap: var(--ms-space-1); padding: var(--ms-space-1); }
.ms-segmented { --ms-local: var(--ms-surface-sunken); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); background: var(--ms-local); }
.ms-segmented > .ms-btn { flex: 1 1 0; color: var(--ms-text-quiet); }
.ms-segmented > :is([aria-checked="true"], [aria-selected="true"]) { --ms-local: var(--ms-surface-card); color: var(--ms-text); background: var(--ms-local); box-shadow: var(--ms-shadow-1); }
.ms-row {
--ms-local: var(--ms-surface-sunken);
display: flex;
align-items: center;
gap: var(--ms-space-3);
inline-size: 100%;
min-block-size: var(--ms-control);
padding: var(--ms-space-2) var(--ms-space-3);
border-radius: var(--ms-radius-md);
background: var(--ms-local);
text-align: start;
font: var(--ms-t-meta);
}
.ms-row--card { min-block-size: var(--ms-control-lg); padding: var(--ms-space-3); border-color: var(--ms-line); }
.ms-section-heading { margin: var(--ms-space-5) 0 var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.ms-section-heading:first-child { margin-block-start: 0; }
.ms-row--menu { --ms-local: var(--ms-surface-card); border-color: transparent; border-radius: var(--ms-radius-sm); }
.ms-row--featured { --ms-local: color-mix(in srgb, var(--ms-accent) 10%, var(--ms-surface-sunken)); border-color: color-mix(in srgb, var(--ms-accent) 30%, var(--ms-line)); }
.ms-row__lead {
flex: none;
display: grid;
place-items: center;
inline-size: var(--ms-control-sm);
block-size: var(--ms-control-sm);
border-radius: var(--ms-radius-sm);
color: var(--ms-accent);
background: color-mix(in srgb, var(--ms-accent) 12%, var(--ms-local));
}
.ms-row__body { flex: 1; min-inline-size: 0; }
.ms-row__body strong { display: block; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.ms-row__body small { display: block; margin-block-start: 0.125rem; color: color-mix(in srgb, var(--ms-text) 78%, var(--ms-local)); font: var(--ms-t-meta); }
.ms-row__trail { flex: none; color: var(--ms-text-quiet); }
.ms-row:active:not(:disabled):not([aria-disabled="true"]) { background: color-mix(in srgb, var(--ms-text) 14%, var(--ms-local)); }
@media (hover: hover) {
.ms-row:hover:not(:disabled):not([aria-disabled="true"]) { background: color-mix(in srgb, var(--ms-text) 7%, var(--ms-local)); }
}
.ms-row[aria-pressed="true"], .ms-row[aria-current="true"], .ms-row[data-selected="true"] { background: color-mix(in srgb, var(--ms-accent) 12%, var(--ms-local)); }
/* Not colour alone (WCAG 1.4.1): a 3px inset bar at the start edge takes no space, so the text does not move. data-selected rows carry a checkbox or check icon instead. */
.ms-row:is([aria-pressed="true"], [aria-current="true"]) { box-shadow: inset 3px 0 0 var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-row:is([aria-pressed="true"], [aria-current="true"]):dir(rtl) { box-shadow: inset -3px 0 0 var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-meta { margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.ms-chip { display: inline-flex; align-items: center; block-size: 1.5rem; padding-inline: var(--ms-space-2); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-pill); background: var(--ms-surface-sunken); color: var(--ms-text); font: var(--ms-t-meta); letter-spacing: normal; vertical-align: middle; }
.ms-chip--selected { border-color: transparent; color: var(--ms-resolved-on-accent-fill, var(--ms-on-accent)); background: var(--ms-resolved-accent-fill, var(--ms-accent)); }
.ms-surface { --ms-local: var(--ms-surface-card); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-lg); background: var(--ms-local); }
.ms-surface--floating { box-shadow: var(--ms-shadow-2); }
.ms-surface--overlay { border-radius: var(--ms-radius-md); box-shadow: var(--ms-shadow-3); }
.ms-modal { --ms-local: var(--ms-surface-card); inline-size: 24rem; max-block-size: calc(100% - max(var(--ms-space-4), var(--ms-safe-top)) - max(var(--ms-space-4), var(--ms-safe-bottom))); inset: max(var(--ms-space-4), var(--ms-safe-top)) max(var(--ms-space-4), var(--ms-safe-right)) max(var(--ms-space-4), var(--ms-safe-bottom)) max(var(--ms-space-4), var(--ms-safe-left)); padding: var(--ms-space-5); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); color: var(--ms-text); background: var(--ms-local); box-shadow: var(--ms-shadow-3); transition: var(--ms-d2) var(--ms-ease-out); }
@starting-style { .ms-modal { opacity: 0; translate: 0 var(--ms-space-2); } }
.ms-modal::backdrop { background: var(--ms-scrim); }
.ms-modal__title { margin: 0; font: var(--ms-t-head); }
.ms-modal__body p { color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.ms-modal__actions { display: flex; justify-content: flex-end; gap: var(--ms-space-2); }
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
/* After every font shorthand, which would reset it. */
.ms-num { font-variant-numeric: tabular-nums; }
@media (forced-colors: active) {
.ms-btn, .ms-row, .ms-chip, .ms-surface, .ms-modal, .ms-segmented, .ms-field > input, .ms-select { border-color: ButtonBorder; }
/* Forced colours drop the gradient chevron, so the select draws its own arrow
   (and none is left beside it where an engine keeps the gradient). */
.ms-select { appearance: auto; background-image: none; }
.ms-btn--primary, .ms-btn[aria-pressed="true"], .ms-segmented > :is([aria-checked="true"], [aria-selected="true"]), .ms-tabbar > [aria-current="page"], .ms-row[aria-pressed="true"], .ms-row[aria-current="true"], .ms-row[data-selected="true"] { forced-color-adjust: none; color: HighlightText; background: Highlight; border-color: Highlight; }
.ms-btn:disabled, .ms-row:disabled, .ms-btn[aria-disabled="true"], .ms-row[aria-disabled="true"] { color: GrayText; border-color: GrayText; }
}
`;
