import { css } from "lit";

/** The switch and the switch row: a label whose whole area is the hit target. Lazy map options and workflow forms carry it. */
export const switchStyles = css`
.ms-switch-row {
display: flex;
align-items: center;
gap: var(--ms-space-3);
min-block-size: var(--ms-control);
color: var(--ms-text);
font: var(--ms-t-body);
cursor: pointer;
}
.ms-switch-row .ms-row__body { display: grid; gap: 0.125rem; overflow-wrap: anywhere; }
.ms-switch-row .ms-meta { margin: 0; color: color-mix(in srgb, var(--ms-text) 78%, var(--ms-local, var(--ms-surface-card))); font: var(--ms-t-meta); }
.ms-switch-row input[type="radio"] { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); cursor: pointer; }
.ms-switch {
position: relative;
flex: none;
inline-size: 3.25rem;
block-size: var(--ms-control);
padding: 0;
border: 0;
background: transparent;
cursor: pointer;
-webkit-tap-highlight-color: transparent;
}
.ms-switch::before {
content: "";
position: absolute;
inset-inline: 0.25rem;
inset-block-start: 50%;
block-size: 1.5rem;
translate: 0 -50%;
border: 1px solid var(--ms-line-strong);
border-radius: var(--ms-radius-pill);
background: color-mix(in srgb, var(--ms-text) 14%, var(--ms-local));
transition: background-color var(--ms-d1) var(--ms-ease-out), border-color var(--ms-d1) var(--ms-ease-out);
}
.ms-switch::after {
content: "";
position: absolute;
inset-inline-start: 0.4375rem;
inset-block-start: 50%;
inline-size: 1.125rem;
block-size: 1.125rem;
translate: 0 -50%;
border-radius: 50%;
background: var(--ms-surface-card);
box-shadow: var(--ms-shadow-1);
transition: inset-inline-start var(--ms-d1) var(--ms-ease-out);
}
.ms-switch[aria-checked="true"]::before { border-color: var(--ms-resolved-indicator, var(--ms-accent)); background: var(--ms-resolved-indicator, var(--ms-accent)); }
.ms-switch[aria-checked="true"]::after { inset-inline-start: calc(100% - 1.5625rem); background: var(--ms-resolved-on-indicator, var(--ms-on-accent)); }
.ms-switch:focus-visible { outline: 0; }
.ms-switch:focus-visible::before { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
.ms-switch:disabled, .ms-switch[aria-disabled="true"] { cursor: default; opacity: 0.55; }
@media (forced-colors: active) {
.ms-switch::before { border-color: ButtonBorder; }
.ms-switch[aria-checked="true"]::before { forced-color-adjust: none; background: Highlight; border-color: Highlight; }
.ms-switch[aria-checked="true"]::after { background: HighlightText; }
}
`;
