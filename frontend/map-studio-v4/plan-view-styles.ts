import { css } from "lit";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import { formControls } from "./form-controls";
import { listStyles } from "./list-styles";
import { base, tokens } from "./tokens";
import { stepperStyles } from "./stepper";

export const planViewStyles = [tokens, base, controls, selectControls, formControls, listStyles, stepperStyles, css`
:host { display: block; }
.ms-chip--attention { gap: var(--ms-space-1); background: color-mix(in srgb, var(--ms-warning) 14%, var(--ms-surface-sunken)); }
.ms-chip--attention .ms-icon { inline-size: 1rem; block-size: 1rem; color: var(--ms-warning); }
.lines { display: grid; gap: 0.125rem; margin: 0; color: var(--ms-text); font: var(--ms-t-meta); }
.line { display: flex; gap: var(--ms-space-1); align-items: flex-start; margin: 0; color: var(--ms-text); }
.line .ms-icon { inline-size: 1rem; block-size: 1rem; color: var(--ms-resolved-indicator, var(--ms-accent)); }
.run-heading { display: flex; align-items: baseline; justify-content: space-between; gap: var(--ms-space-2); flex-wrap: wrap; margin: var(--ms-space-3) 0 var(--ms-space-2); }
.run-heading h3 { margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.summary { margin: 0 0 var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-body); }
.ms-group:has(> .plan-list-item) { border: 1px solid var(--ms-line); }
.plan-list-item { position: relative; isolation: isolate; }
.plan-list-row > .plan-open { position: static; }
.plan-open::after { content: ""; position: absolute; inset: 0; }
.plan-list-row > .plan-run, .plan-run-reason :is(button, a) { position: relative; z-index: 1; }
.plan-list-row { display: flex; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; padding: var(--ms-space-1) var(--ms-space-2) var(--ms-space-1) var(--ms-space-4); }
.plan-open .ms-row__body { gap: var(--ms-space-1); }
.plan-open .ms-row__title { flex-wrap: wrap; }
.plan-open .ms-row__title bdi, .plan-open .ms-row__detail {
  overflow: visible; text-overflow: clip; white-space: normal; overflow-wrap: anywhere;
}
.plan-open .ms-row__detail { color: var(--ms-text-quiet); }
@container (max-width: 17rem) {
  .plan-list-row { flex-direction: column; align-items: stretch; gap: 0; padding: var(--ms-space-2); }
  .plan-list-row > .plan-open { flex: auto; }
  .plan-list-row > .plan-run { inline-size: 100%; }
}
.plan-list-row > .plan-open { --ms-local: inherit; flex: 1; min-inline-size: 0; padding-inline: 0; }
.plan-list-row > .plan-run { flex: none; min-inline-size: var(--ms-control); min-block-size: var(--ms-control); padding-inline: var(--ms-space-4); }
.plan-run-reason { display: block; margin: 0 var(--ms-space-4) var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.problem { margin: 0 0 var(--ms-space-2); padding: var(--ms-space-3); border-radius: var(--ms-radius-md); background: color-mix(in srgb, var(--ms-danger) 12%, var(--ms-surface-card)); font: var(--ms-t-meta); }
.areas-row { margin-block-start: var(--ms-space-3); }
/* Edit. */
.edit { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ms-space-2); }
.edit-group { min-inline-size: 0; }
.edit-group > summary, .plan-occupancy {
  --ms-local: var(--ms-surface-card); background: var(--ms-local); border-radius: var(--ms-radius-md);
}
.skipped > li:not([data-missing-rooms]), .skipped [data-missing-rooms] button { display: flex; flex-wrap: wrap; align-items: center; gap: 2px var(--ms-space-2); min-block-size: 44px; padding: 6px var(--ms-space-4); overflow-wrap: anywhere; font: var(--ms-t-body); }
.skipped [data-missing-rooms] button { inline-size: 100%; border: 0; background: transparent; color: inherit; text-align: start; cursor: pointer; }
.skipped > li[data-daily-limit-held]:has(.limits) { display: block; padding: 0; }
.skipped .limits .limit-value { overflow-wrap: anywhere; max-inline-size: 65%; text-align: end; }
.skipped li > .ms-meta, .skipped [data-missing-rooms] .ms-meta { margin-inline-start: auto; }
.skipped + button { margin-block-start: var(--ms-space-3); }
.run-step { display: flex; align-items: baseline; justify-content: space-between; gap: 0 var(--ms-space-2); flex-wrap: wrap; }
.run-step .ms-row__title bdi, .run-step .ms-row__detail { white-space: normal; overflow-wrap: anywhere; overflow: visible; }
.run-step .ms-row__detail { margin-block-start: 0; }
.run-setting { margin: 0; padding: var(--ms-space-3) var(--ms-space-4); border-radius: var(--ms-radius-md) var(--ms-radius-md) 0 0; background: var(--ms-surface-card); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.run-setting + [aria-describedby="run-setting"] { border-radius: 0 0 var(--ms-radius-md) var(--ms-radius-md); border-block-start: 1px solid var(--ms-line); }
.run-setting + [aria-describedby="run-setting"] > .ms-row { min-block-size: 44px; }
:host > .ms-meta { margin-block: var(--ms-space-2); }
.edit-group > summary::-webkit-details-marker { display: none; }
.edit-group[open] > summary .ms-icon { rotate: 180deg; }
.edit-group > summary > span { grid-column: 1; font-weight: var(--ms-w-medium); }
.edit-group > summary > small { grid-column: 1; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.edit-group > summary > .ms-icon { grid-column: 2; grid-row: 1 / 3; color: var(--ms-text-quiet); }
.edit-group > summary {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0.125rem var(--ms-space-2);
  min-block-size: var(--ms-control); padding: var(--ms-space-3); overflow-wrap: anywhere; cursor: pointer;
}
.edit-group > summary:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
.edit-group__body { display: grid; gap: var(--ms-space-3); padding-block-start: var(--ms-space-2); }
[data-plan-edit-group="cleaning-order"][open] { background: var(--ms-surface-card); border-radius: var(--ms-radius-md); }
[data-plan-edit-group="cleaning-order"][open] > summary small { display: none; }
[data-plan-edit-group="cleaning-order"][open] > summary .ms-icon { grid-row: 1; }
[data-plan-edit-group="cleaning-order"] > .edit-group__body { padding: 0 var(--ms-space-3) var(--ms-space-3); }
.sensor-rooms summary { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: var(--ms-space-2); min-block-size: 46px; cursor: pointer; list-style: none; overflow-wrap: anywhere; }
.sensor-rooms summary::-webkit-details-marker { display: none; }
.sensor-rooms summary small { color: var(--ms-text-quiet); font: var(--ms-t-meta); max-inline-size: 16ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sensor-rooms details + details { border-block-start: 1px solid var(--ms-line); }
.sensor-rooms details[open] > summary .ms-icon { rotate: 180deg; }
.sensor-other { position: relative; display: flex; gap: 6px; align-items: center; padding-inline-start: 36px; min-block-size: 44px; font: var(--ms-t-meta); color: var(--ms-text-quiet); }
.sensor-rooms summary + p { margin-block: 0; }
.sensor-rooms summary + p + .sensor-other { padding-inline-start: 0; font: var(--ms-t-body); color: var(--ms-text); }
.sensor-other select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.sensor-other:focus-within { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); }
.sensor-rooms p { margin: var(--ms-space-2) 0 var(--ms-space-3); overflow-wrap: anywhere; }
.sensor-choice { display: flex; align-items: center; gap: 12px; min-block-size: 44px; padding-inline: 4px; cursor: pointer; overflow-wrap: anywhere; }
.sensor-choice input { flex: none; inline-size: 20px; block-size: 20px; margin: 0; accent-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.sensor-choice small { display: block; }
.order-list { list-style: none; margin: 0; padding: 0; }
.order-step { display: flex; position: relative; align-items: center; background: var(--ms-surface-card); }
.order-step + .order-step { border-block-start: 1px solid var(--ms-line); }
.order-step label { display: flex; position: relative; flex: 1; align-items: center; min-block-size: 48px; gap: var(--ms-space-2); overflow-wrap: anywhere; font: var(--ms-t-body); }
.order-step .ms-meta { flex: none; inline-size: 2rem; text-align: center; }
.order-step select.ms-select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.order-step:has(:focus-visible) { outline: 2px solid var(--ms-accent); outline-offset: -2px; border-radius: var(--ms-radius-sm); }
.order-grip { display: grid; place-items: center; flex: none; width: 44px; min-height: 48px; touch-action: none; cursor: grab; user-select: none; }
.order-grip .ms-icon { inline-size: 24px; block-size: 24px; }
.order-step:has(:disabled) .order-grip { visibility: hidden; }
.order-step[data-dragging] { z-index: 1; box-shadow: 0 3px 12px rgb(0 0 0 / 15%); border-radius: var(--ms-radius-sm); }
.order-step[data-dragging] .order-grip { cursor: grabbing; }
.edit-group__body > .order { display: grid; gap: var(--ms-space-2); margin: 0; padding: 0; border: 0; font: var(--ms-t-meta); }
.plan-options > :is(.ms-switch-row, .plan-home, [data-plan-preview]) { padding-inline: var(--ms-space-3); }
.plan-options > [data-plan-preview] { background: transparent; font: var(--ms-t-body); }
.plan-options > [data-plan-preview] > .ms-icon { color: var(--ms-text-quiet); }
.plan-occupancy { min-inline-size: 0; padding: var(--ms-space-2) var(--ms-space-3); }
.plan-occupancy .sensor-rooms { margin-block-start: var(--ms-space-2); }
.edit-disclosure { flex: 1; display: flex; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; min-block-size: var(--ms-control); padding: var(--ms-space-2) var(--ms-space-1); border: 0; border-radius: var(--ms-radius-sm); color: inherit; background: transparent; font: inherit; text-align: start; cursor: pointer; }
.edit-disclosure:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -2px; }
[aria-labelledby="edit-rooms"] > .ms-row { padding-block: 0; }
[aria-labelledby="edit-rooms"] .ms-row__title bdi { white-space: normal; overflow-wrap: anywhere; }
.edit-disclosure > .ms-icon { flex: none; color: var(--ms-text-quiet); }
.edit-disclosure .ms-row__detail { white-space: normal; overflow-wrap: anywhere; }
.edit-rooms { display: grid; gap: var(--ms-space-2); min-inline-size: 0; margin-block-start: var(--ms-space-2); }
.edit-rooms__head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 var(--ms-space-2); }
.edit-rooms__head h3 { margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.edit-rooms > p { margin: 0; }
.edit-rooms .ms-group-title { margin-inline: 0; }
/* One room's or custom area's settings, opened from its row. */
.room-sheet { display: grid; gap: var(--ms-space-2); min-inline-size: 0; }
.room-sheet__head { display: grid; justify-items: start; gap: var(--ms-space-2); }
.room-sheet__head > button { gap: var(--ms-space-1); min-block-size: var(--ms-control); }
.room-sheet__head h3 { margin: 0 2px; font: var(--ms-t-head); overflow-wrap: anywhere; justify-self: stretch; }
.room-sheet__head h3:focus { outline: none; }
.room-sheet__head h3:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 0; }
.room-sheet__head p { margin: 0; }
.sheet-group { min-inline-size: 0; }
.sheet-group > .ms-group-title { margin-inline: 0; margin-block-start: var(--ms-space-2); }
.sheet-group > .ms-group > :is(.ms-switch-row, .sheet-fields, .room-stop) { padding: var(--ms-space-2) var(--ms-space-3); }
.sheet-group > .ms-group > * + * { border-block-start: 1px solid var(--ms-line); }
.sheet-fields { display: grid; gap: var(--ms-space-2); }
.sheet-routine { margin-block-start: var(--ms-space-2); }
.sheet-routine > .schedule { border-block-start: 0; }
.plan-room-search input { font-size: calc(16rem/14); min-inline-size: 0; }
.edit-moves { display: flex; }
.relink { margin-block: var(--ms-space-2); max-inline-size: 100%; overflow-wrap: anywhere; white-space: normal; }
[data-room-missing-row] [data-room-missing] { margin-block-start: var(--ms-space-2); }
.ms-row:has([data-room-missing-row]) { align-items: flex-start; }
.run-end { display: grid; gap: var(--ms-space-2); }
.run-end > summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); font-weight: var(--ms-w-medium); cursor: pointer; }
.ms-split.room-mode { grid-template-columns: repeat(auto-fit, minmax(min(10rem, 100%), 1fr)); }
.room-mode .ms-field { min-inline-size: 0; align-content: end; }
.schedule { display: grid; gap: var(--ms-space-2); min-inline-size: 0; border-block-start: 1px solid var(--ms-line); }
.schedule-head { position: relative; padding-block-start: var(--ms-space-1); }
.schedule-head h3 small { display: block; font: var(--ms-t-meta); color: var(--ms-text-quiet); }
.schedule-head h3 { margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.sched-summary { display: flex; align-items: center; justify-content: space-between; gap: var(--ms-space-2); width: 100%; }
.sched-work { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--ms-space-1); min-width: 0; }
.advanced .schedule-note:first-of-type { padding-block-end: var(--ms-space-3); border-block-end: 1px solid var(--ms-line); }
.advanced .schedule-note strong { display: block; font-weight: var(--ms-w-medium); }
.advanced .schedule-note + .schedule-note { margin-block-start: var(--ms-space-2); }
.sched-controls { display: flex; align-items: center; flex-wrap: wrap; gap: var(--ms-space-2); font: var(--ms-t-meta); }
.sched-controls .ms-stepper { grid-template-columns: var(--ms-control) max(3rem, var(--ms-control)) var(--ms-control); }
.sched-picker { display: inline-grid; align-items: center; max-inline-size: 100%; }
.sched-picker > * { grid-area: 1 / 1; }
.sched-picker > .ms-icon { justify-self: end; pointer-events: none; inline-size: 1.125rem; block-size: 1.125rem; }
@media (forced-colors: active) { .sched-picker > .ms-icon { display: none; } }
.sched-picker .sched-level { inline-size: auto; min-inline-size: 0; max-inline-size: 100%; padding-inline: 0 1.25rem; border-color: transparent; background: transparent; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.sched-work .ms-meta { margin: 0; margin-inline-start: auto; }
.sched-work .ms-meta[data-due-next] { color: var(--ms-text); font-weight: var(--ms-w-medium); }
.sched-work [data-due-next]::before { content: ""; display: inline-block; margin-inline-end: var(--ms-space-1); inline-size: .4rem; block-size: .4rem; border-radius: 50%; vertical-align: middle; background: var(--ms-resolved-indicator, var(--ms-accent)); }
.sched-work .ms-row__title { cursor: pointer; flex: 1 1 auto; min-block-size: var(--ms-control); display: inline-flex; align-items: center; }
/* Reasons keep the text colour; the glyph carries the tone. */
.sched-reason { display: flex; gap: var(--ms-space-1); align-items: flex-start; color: var(--ms-text); }
.sched-reason .ms-icon { flex: none; inline-size: 1rem; block-size: 1rem; color: var(--ms-warning); }

/* "More for {room}": the plan tools' menu, anchored to the heading's end. */
.room-more { position: absolute; inset-inline-end: 0; inset-block-start: var(--ms-space-1); }
.room-more .menu { position: absolute; z-index: 18; inset-block-start: calc(100% + var(--ms-space-1)); inset-inline-end: 0; display: grid; min-inline-size: 14rem; padding: var(--ms-space-1); }
.room-more .menu .ms-row { justify-content: flex-start; inline-size: 100%; }
.room-more__reason { padding: var(--ms-space-1) var(--ms-space-3); }
.ms-row--danger { color: var(--ms-resolved-danger-text, var(--ms-danger)); }
.room-more-divider { block-size: 1px; margin: var(--ms-space-1) var(--ms-space-2); background: var(--ms-line); }
/* Advanced: a 44 px disclosure with the ms-* chevron, opened without animation. */
.advanced > summary { display: flex; gap: var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); font-weight: var(--ms-w-medium); list-style: none; cursor: pointer; }
.advanced > summary::-webkit-details-marker { display: none; }
.advanced > summary .ms-icon { inline-size: 1.25rem; block-size: 1.25rem; }
.advanced[open] > summary .ms-icon { rotate: 90deg; }
.advanced > summary:dir(rtl) .ms-icon { scale: -1 1; }
.advanced[open] > summary:dir(rtl) .ms-icon { rotate: -90deg; }
.advanced > summary:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; border-radius: var(--ms-radius-xs); }
.frequency-choice > summary .ms-icon { width: 1.25rem; height: 1.25rem; rotate: 90deg; }
.frequency-choice[open] > summary .ms-icon { rotate: -90deg; }
.frequency-choice > summary { gap: var(--ms-space-2); justify-content: space-between; display: flex; align-items: center; list-style: none; cursor: pointer; height: auto; min-height: var(--ms-control); }
.frequency-choice > summary::-webkit-details-marker { display: none; }
.frequency-choice > summary:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); }
.schedule-head:has(.room-more) summary { margin-inline-end: calc(var(--ms-control) + var(--ms-space-1)); }
.frequency-choice > summary .ms-icon { flex: none; }
.scope { display: grid; min-width: 0; margin: 0; padding: 0; border: 0; }
.scope.ms-group > label.ms-row { cursor: pointer; flex-wrap: nowrap; }
.schedule:not(:has(.frequency-choice[open])) > [data-idle-routine] { display: none; }
.frequency-choice[open] h3 small { display: none; }
.schedule-note { overflow-wrap: anywhere; margin: 0; color: var(--ms-text); font: var(--ms-t-meta); }
/* A selected row is Highlight in forced colors; its open settings return to
   the system's own colours so their text stays readable. */
@media (forced-colors: active) { .problem { border: 1px solid CanvasText; } }
`];
