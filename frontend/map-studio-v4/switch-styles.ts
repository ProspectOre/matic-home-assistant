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
.ms-switch-row input[type="radio"] { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); cursor: pointer; }
.ms-switch {
position: relative;
flex: none;
inline-size: calc(52rem/14);
block-size: var(--ms-control);
padding: 0;
border: 0;
background: transparent;
cursor: pointer;
-webkit-tap-highlight-color: transparent;
}
/* Home Assistant's switch: a thin track under a round thumb that takes the
   accent when on, at its sizes on Home Assistant's 14px root (tokens.ts).
   Its theme variables come first, as everywhere. */
.ms-switch::before {
content: "";
position: absolute;
inset-inline: calc(8rem/14);
inset-block-start: 50%;
block-size: 1rem;
translate: 0 -50%;
border-radius: var(--ms-radius-pill);
background: color-mix(in srgb, var(--switch-unchecked-track-color, var(--ms-text)) 50%, transparent);
transition: background-color var(--ms-d1) var(--ms-ease-out);
}
.ms-switch::after {
content: "";
position: absolute;
inset-inline-start: calc(4rem/14);
inset-block-start: 50%;
inline-size: calc(20rem/14);
block-size: calc(20rem/14);
translate: 0 -50%;
border-radius: 50%;
background: var(--switch-unchecked-button-color, var(--ms-surface-card));
/* The ring keeps an off thumb visible on a card of its own color. */
box-shadow: 0 0 0 1px var(--ms-line-strong), var(--ms-shadow-1);
transition: inset-inline-start var(--ms-d1) var(--ms-ease-out), background-color var(--ms-d1) var(--ms-ease-out);
}
.ms-switch[aria-checked="true"]::before { background: color-mix(in srgb, var(--switch-checked-track-color, var(--ms-resolved-indicator, var(--ms-accent))) 54%, transparent); }
.ms-switch[aria-checked="true"]::after { box-shadow: var(--ms-shadow-1); inset-inline-start: calc(100% - 24rem/14); background: var(--switch-checked-button-color, var(--ms-resolved-indicator, var(--ms-accent))); }
.ms-switch:focus-visible { outline: 0; }
.ms-switch:focus-visible::before { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 5px; }
.ms-switch:disabled, .ms-switch[aria-disabled="true"] { cursor: default; opacity: 0.55; }
@media (forced-colors: active) {
.ms-switch::before { border: 1px solid ButtonBorder; }
.ms-switch::after, .ms-switch[aria-checked="true"]::after { forced-color-adjust: none; background: ButtonText; }
.ms-switch[aria-checked="true"]::before { forced-color-adjust: none; background: Highlight; border-color: Highlight; }
}
`;
