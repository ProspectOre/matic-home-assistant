import { css } from "lit";

export const rowContentStyles = css`
.ms-row__body { flex: 1; min-inline-size: 0; }
.ms-row__body strong { display: block; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.ms-row__body small { display: block; margin-block-start: 0.125rem; color: color-mix(in srgb, var(--ms-text) 78%, var(--ms-local)); font: var(--ms-t-meta); }
.ms-row__trail { flex: none; color: var(--ms-text-quiet); }
`;

// Home shortcuts and workflow lists load with their row styles.
export const listStyles = css`
.ms-section-heading { margin: var(--ms-space-5) 0 var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.ms-section-heading:first-child { margin-block-start: 0; }
/* Reserve the same space on each row so selection never moves the text. */
.ms-row[aria-current]::after { content: ""; flex: none; width: .375rem; height: .75rem; visibility: hidden; border: solid currentColor; border-width: 0 2px 2px 0; transform: rotate(45deg); }
.ms-row[aria-current="true"]::after { visibility: visible; }

.ms-row--card { min-block-size: var(--ms-control-lg); padding: var(--ms-space-3); border-color: var(--ms-line); }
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
${rowContentStyles}
.ms-group { --ms-local: var(--ms-surface-card); margin: 0; padding: 0; list-style: none; border-radius: var(--ms-radius-md); background: var(--ms-local); }
/* The separator runs from where the row's text starts (the border, the padding, and the lead or checkbox with its gap) to where its trailing value ends. */
.ms-group > * { --ms-row-inset: calc(var(--ms-space-4) + 1px); position: relative; }
.ms-group > :has(.ms-row__lead) { --ms-row-inset: calc(var(--ms-control-sm) + var(--ms-space-4) + var(--ms-space-3) + 1px); }
.ms-group > :has(> .ms-check) { --ms-check-end: calc(max(1.25rem + var(--ms-space-3) * 2, var(--ms-control)) + var(--ms-space-3)); --ms-row-inset: calc(var(--ms-check-end) + var(--ms-space-1) + 1px); }
.ms-group > :has(> .ms-check .ms-row__body) { --ms-row-inset: calc(1.25rem + var(--ms-space-3) * 2 + 1px); }
.ms-row--expanded .ms-group > * { --ms-row-inset: calc(var(--ms-space-2) + 1px); }
.ms-group > .ms-row:has(> .ms-check) > .ms-row__body { padding-inline-start: var(--ms-space-1); }
.ms-group > * + *::before { content: ""; position: absolute; inset-block-start: 0; inset-inline: var(--ms-row-inset) var(--ms-space-4); border-block-start: 1px solid var(--ms-line); pointer-events: none; }
.ms-group > [data-break]::before { inset-inline: 0; border-block-start: 2px dashed var(--ms-line-strong); }
.ms-group > .ms-row, .ms-group > li > .ms-row { --ms-local: inherit; padding-inline: var(--ms-space-4); }
.ms-group > .ms-row { flex-wrap: wrap; }
/* One rounded surface: rows are square, and only the first and last item round the group's outer corners. */
.ms-group > .ms-row, .ms-group > li > .ms-row { border-radius: 0; }
.ms-group > :first-child, .ms-group > :first-child > .ms-row { border-start-start-radius: var(--ms-radius-md); border-start-end-radius: var(--ms-radius-md); }
.ms-group > :last-child, .ms-group > :last-child > .ms-row { border-end-start-radius: var(--ms-radius-md); border-end-end-radius: var(--ms-radius-md); }
.ms-group > .ms-row:not(button) { cursor: default; }
.ms-group > .ms-row:has(> .ms-check) { padding-inline-start: 0; }
.ms-group > .ms-row > .ms-check:has(.ms-row__body) { flex: 1; }
/* A lone checkbox is a full 44px target, and a long detail line cannot squeeze it. */
.ms-group > .ms-row > .ms-check:not(:has(.ms-row__body)) { flex: none; justify-content: center; min-inline-size: var(--ms-control); }
.ms-group-title { margin: var(--ms-space-4) var(--ms-space-3) var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.ms-row .ms-chip { flex: none; }
.ms-row__title { display: flex; gap: var(--ms-space-1) var(--ms-space-2); align-items: center; min-inline-size: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.ms-row__title bdi { overflow: hidden; min-inline-size: 0; text-overflow: ellipsis; white-space: nowrap; }
[data-area-row] .ms-row__title bdi,
.edit-disclosure .ms-row__title bdi { overflow: visible; white-space: normal; overflow-wrap: anywhere; }
.ms-row__detail { overflow: hidden; margin-block-start: 0.125rem; color: color-mix(in srgb, var(--ms-text) 78%, var(--ms-local)); font: var(--ms-t-meta); text-overflow: ellipsis; white-space: nowrap; }
.ms-row__body > .ms-chip { margin-block-start: var(--ms-space-1); }
.ms-row--expanded { display: grid; flex: 1 0 100%; gap: var(--ms-space-2); min-inline-size: 0; margin-inline-end: calc(var(--ms-space-4) * -1); padding: var(--ms-space-2) var(--ms-space-2) var(--ms-space-3); }
.ms-row--expanded .ms-group { --ms-local: var(--ms-surface-sunken); }
/* The tint of a selected row drops quiet text under AA; pull it towards the body colour. */
.ms-row--expanded :is(.ms-field, .ms-meta) { color: color-mix(in srgb, var(--ms-text-quiet) 70%, var(--ms-text)); }
.ms-row--expanded .ms-group > .ms-row { padding-inline: var(--ms-space-2); }
.ms-empty { display: grid; gap: var(--ms-space-3); justify-items: start; }
.ms-empty p { margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-body); }
.ms-split { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--ms-space-2); }
@media (max-width: 25rem) { .ms-split { grid-template-columns: 1fr; } }
@media (forced-colors: active) {
.ms-group > * + *::before { border-block-start-color: ButtonBorder; }
.ms-row--expanded { forced-color-adjust: auto; color: CanvasText; background: Canvas; }
.ms-group [data-selected] .ms-row__detail { color: inherit; }
}
`;
