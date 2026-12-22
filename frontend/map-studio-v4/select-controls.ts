import { css } from "lit";

// Selects first appear with the floor picker or a loaded workflow, not on
// the first map frame. Keep their rules with those optional controls.
export const selectControls = css`
.ms-select {
--ms-local: var(--ms-surface-card);
inline-size: 100%;
min-block-size: var(--ms-control);
padding-inline: var(--ms-space-3);
border: 1px solid var(--ms-line-strong);
border-radius: var(--ms-radius-sm);
color: var(--ms-text);
background: var(--ms-local);
font: var(--ms-t-meta);
/* The chevron uses the control's text color and moves to the start in RTL. */
appearance: none;
padding-inline-end: 2rem;
background-image: conic-gradient(from -45deg at 50% 100%, currentColor 90deg, transparent 0);
background-repeat: no-repeat;
/* Twice as wide as tall: a square box would clip the triangle into a shield. */
background-size: 0.625rem 0.3125rem;
background-position: calc(100% - var(--ms-space-3)) 50%;
text-overflow: ellipsis;
}
.ms-select:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 1px; border-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-select:disabled { color: var(--ms-text-disabled); cursor: default; }
.ms-select:dir(rtl) { background-position: var(--ms-space-3) 50%; }
.ms-select.ms-num { font-variant-numeric: tabular-nums; }
@media (forced-colors: active) {
/* Use the native arrow in forced colours, without adding a second glyph. */
.ms-select { border-color: ButtonBorder; appearance: auto; background-image: none; }
}
`;
