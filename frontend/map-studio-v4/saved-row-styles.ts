import { css } from "lit";

export const savedRowStyles = css`
.saved-row { display: flex; flex-wrap: wrap; gap: 0 var(--ms-space-2); align-items: center; min-inline-size: 0; padding-inline-end: var(--ms-space-3); }
/* The whole row opens it; only its button is above that. */
.saved-row > .saved-row__open { --ms-local: inherit; position: static; flex: 1 1 10rem; min-inline-size: 0; padding-inline-end: 0; }
.saved-row__open::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
.saved-row :is(.ms-row__title bdi, .ms-row__detail) { overflow: visible; text-overflow: clip; white-space: normal; overflow-wrap: anywhere; }
.saved-row .ms-row__title { flex-wrap: wrap; }
.saved-row__run { position: relative; z-index: 1; flex: none; margin-block: var(--ms-space-1); margin-inline-start: auto; min-block-size: var(--ms-control); padding-inline: var(--ms-space-4); background: color-mix(in srgb, var(--ms-accent) 12%, var(--ms-local)); }
.saved-row .saved-row__run[aria-disabled="true"] { background: transparent; }
.saved-row .saved-row__reason { display: flex; gap: var(--ms-space-1); align-items: flex-start; color: var(--ms-text); }
.saved-row__reason .ms-icon { flex: none; inline-size: 1rem; block-size: 1rem; margin-block-start: 0.125rem; color: var(--ms-warning); }
@media (forced-colors: active) { .saved-row__run { border-color: ButtonBorder; } }
`;
