import { css, unsafeCSS } from "lit";
import { PLAN_TOOLS_TAG } from "./element-tags";
import { lateShellStyles } from "./late-shell-styles";
import { savedRowStyles } from "./saved-row-styles";

// Shell rules for markup that renders only once the workflow chunk is ready
// (the Back button, the action bar's summary and jump, the grip's Back
// column and the sheet's brush settings). The discard dialog stays with the shell:
// a Draw draft can be dirty while this chunk failed. The shell adopts them with its
// own styles when the chunk loads, so startup does not carry them.
export const shellWorkflowStyles = css`
    ${lateShellStyles}
    [data-notice-slot] { margin-block-start: var(--ms-space-3); }
    .narrow [data-notice-slot] { margin-block-end: var(--ms-space-2); }
    .ms-btn--primary[aria-disabled="true"]:not(.clean-bar > *) { --ms-local: color-mix(in srgb, var(--ms-text) 12%, var(--ms-surface-card)); color: var(--ms-text); background: var(--ms-local); border-color: transparent; }
    .narrow .panel-top { max-block-size: 50%; padding-block-start: var(--ms-space-1); overflow: auto; overscroll-behavior: contain; }
    /* The open More menu holds focus and hangs below the heading: a scroller there would cut off all but its first line. */
    .narrow .panel-top:has(${unsafeCSS(PLAN_TOOLS_TAG)}:focus-within) { overflow: visible; }
    /* Editing a plan leaves the grip only its handle; the heading below it still swipes the sheet. */
    .narrow .sheet-grip:not(:has(.now-bar)) { min-block-size: 24px; padding-block: 0; }
    .compact .sheet-grip .action-bar { display: contents; }
    .compact .sheet-grip .ms-btn--block { inline-size: auto; min-block-size: var(--ms-control); }

    .workflow > .action-bar { flex: none; }
    .action-bar { display: grid; gap: var(--ms-space-2); margin-block-start: auto; padding-block-start: var(--ms-space-4); }
    .narrow .mobile-sheet .action-bar { flex: none; margin-block-start: 0; padding-block-start: var(--ms-space-2); }

    .panel-heading { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; }
    /* The end margin leaves room for the focus ring. */
    .panel-heading h2 { flex: 1; margin: 0; margin-inline-end: 0.5rem; min-inline-size: 0; font: var(--ms-t-title); }
    .panel-heading h2:focus { outline: none; }
    .panel-heading h2:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 4px; border-radius: var(--ms-radius-xs); }

    /* Keep room and plan headings intact. */
    .mobile-sheet .sheet-panel > .panel-top,
    .mobile-sheet[data-workflow="plans"] .sheet-grip { flex-shrink: 0; }
    .root:not(.compact) .inspector[data-workflow="rooms"]:not([data-detent="peek"]) .action-reason:has(.ms-sr-only) { position: absolute; }

    /* Cancel, Clean and, for one room, a quiet Go to room, in one row. On a short sheet that row is the grip's. */
    .inspector:where([data-workflow="rooms"]) .action-bar { display: flex; flex-wrap: wrap; }
    .inspector[data-workflow="rooms"] .action-bar > .ms-btn { flex: 1 1 0; inline-size: auto; min-inline-size: max-content; }
    .inspector[data-workflow="rooms"] .action-bar > .ms-btn--primary { flex-grow: 3; }
    .inspector[data-workflow="rooms"] .action-bar .ms-btn--primary ~ .ms-btn--secondary { background: transparent; border-color: transparent; padding-inline: var(--ms-space-1); font: var(--ms-t-meta); }
    .inspector[data-workflow="rooms"] .panel-heading .ms-btn--icon { background: transparent; border-color: transparent; }
    .inspector[data-workflow="rooms"] [data-notice-slot]:has(.notice) { margin-block-end: var(--ms-space-2); }
    .inspector[data-workflow="rooms"] .action-bar > :is(.action-summary, .action-reason) { flex: 1 0 100%; }
    .mobile-sheet:is([data-workflow="rooms"], [data-workflow="plan"]) .panel-heading { margin-block-end: var(--ms-space-1); }

    /* The map already shows its saved date above the half-height sheet. */
    .mobile-sheet[data-workflow="history"][data-detent="half"]:has([saved-status]) .now-bar:not(:has(button)) { display:none; }
    /* With no status to hold, the grip keeps only its handle. */
    .mobile-sheet[data-workflow="history"][data-detent="half"]:has([saved-status]) .sheet-grip:not(:has(.now-bar button)) { min-block-size: 24px; padding-block: 0; }
    .narrow .mobile-sheet[data-workflow="photos"][data-detent="half"] { block-size: min(68%, 36rem); }
    .home-actions:not(.problem) { display: flex; }
    .home-actions { margin: 0 0 var(--ms-space-4); }
    .queue-actions { display: flex; gap: var(--ms-space-2); flex-wrap: wrap; }
    .queue-actions button { flex: 1 1 max-content; white-space: normal; }
    .queue { display: grid; gap: var(--ms-space-2); margin: 0 0 var(--ms-space-4); }

    .workspace:has([photo-editing]) .panel-heading { display:none; }
    /* Settle the map and the scrollable trail controls in the same layout pass. */
    .narrow .mobile-sheet[data-workflow="runs"][data-detent="half"] { transition:none; }
    .narrow .mobile-sheet:has([trail-review]) .panel-heading { display:none; }
    .narrow .mobile-sheet:has([trail-review][trail-quiet]) .sheet-grip:not(:has(.now-actions, .action-bar)) .now-bar:not(:has(button)) { display:none; }
    .narrow .mobile-sheet[data-detent]:not([data-detent="peek"]):has([trail-review]) { block-size:auto; max-block-size:60%; }
    .narrow .mobile-sheet[data-detent]:not([data-detent="peek"]):has([trail-review]) .sheet-panel { flex:0 1 auto; }
    .narrow .mobile-sheet[data-detent]:not([data-detent="peek"]):has([trail-review]) .sheet-body { flex:0 1 auto; }
    .workspace:has([trail-review]) .sheet-scrim { display:none; }
    .workspace.comparison { grid-template-columns: minmax(0, 1fr); }
    .workspace.comparison > .canvas { display: none; }
    .workspace.comparison > .inspector:not(.mobile-sheet) { padding-inline-start: var(--ms-safe-start); }
    .comparison .panel-heading, .comparison .panel-description, .comparison .sheet-handle,
    .comparison .sheet-grip > .skip-link, .comparison .sheet-scrim { display:none; }
    .comparison .sheet-grip { pointer-events:none; }
    .comparison .sheet-grip button { pointer-events:auto; }
    .workspace.comparison > .inspector,
    .narrow .workspace.comparison > .mobile-sheet[data-detent] {
      grid-area: 1 / 1 / 2 / -1; position: relative; inset: auto; transform: none;
      border-radius:0; box-shadow:none; transition:none;
      block-size: 100%; max-block-size: 100%; border-inline-start: 0;
    }

    .panel-back { flex: none; }
    /* A long plan or room name wraps to a second line before it is cut. */
    .panel-heading bdi { display: -webkit-box; overflow: hidden; overflow-wrap: anywhere; text-overflow: ellipsis; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    /* A custom area's name has the heading to itself: its Back is the arrow alone, as on a phone. */
    [data-workflow="areaReview"] .panel-heading h2 bdi { -webkit-line-clamp: 3; }
    .panel-description { margin: var(--ms-space-1) 0 var(--ms-space-4); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
    .panel-heading { margin-block-end: var(--ms-space-2); }
    .mobile-sheet[data-workflow="none"] .panel-heading:has(> .ms-sr-only:only-child) { margin-block-end: 0; }
    .queue [aria-current="step"] .ms-row__lead {
      background: var(--ms-resolved-accent-fill, var(--ms-accent)); color: var(--ms-resolved-on-accent-fill, var(--ms-on-accent));
    }
    .queue .ms-row[aria-current]::after { display: none; }
    .queue [data-done] .ms-row__lead { background: none; color: var(--ms-text-quiet); }
    .queue .problem-line { display: flex; gap: var(--ms-space-1); align-items: flex-start; color: var(--ms-text); }
    .queue .problem-line .ms-icon { flex: none; inline-size: 1rem; block-size: 1rem; color: var(--ms-warning); }

    .queue .ms-field { display: grid; gap: var(--ms-space-1); font: var(--ms-t-meta); }
    .queue-add > .ms-btn { inline-size: 100%; justify-content: start; gap: var(--ms-space-2); }
    .queue-change { display: grid; gap: var(--ms-space-2); margin-block-start: var(--ms-space-2); }

    /* minmax(0, 1fr): a card's one-line name must not widen the column. */
    .live-reason { margin-block-end: var(--ms-space-2); }
    .quick-actions { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ms-space-2); }
    .narrow .clean-bar:has(~ .home-shortcuts):not(:has(~ .home-shortcuts-heading)) { margin-block-end: var(--ms-space-3); }
    .narrow .home-shortcuts:last-child { margin-block-end: var(--ms-space-2); }
    .home-shortcuts-heading { display: flex; align-items: center; justify-content: space-between; min-block-size: var(--ms-control-sm); margin-block: 0 var(--ms-space-1); }
    /* The heading already provides space between these two groups. */
    .narrow .clean-bar:has(~ .home-shortcuts-heading),
    .narrow .home-shortcuts-heading { margin-block-end: 0; }
    .home-shortcuts-heading h3 { margin: 0; }
    ${savedRowStyles}
    .home-shortcuts .shortcut-edit { flex-wrap: nowrap; gap: var(--ms-space-1); padding: 2px var(--ms-space-1); }
    .shortcut-grip { display: grid; place-items: center; inline-size: var(--ms-control); min-block-size: var(--ms-control);
      touch-action: none; user-select: none; cursor: grab; }
    .shortcut-edit[data-dragging] { z-index: 1; background: var(--ms-surface-card); box-shadow: 0 3px 12px rgb(0 0 0 / 15%); }
    .shortcut-edit[data-dragging] .shortcut-grip { cursor: grabbing; }
    .shortcut-order { display: flex; }
    .pins-error { display: grid; grid-column: 1 / -1; justify-items: start; gap: var(--ms-space-2); margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); }

    .paired { grid-template-columns: 1fr 1fr; align-items: center; }
    .action-reason { margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); text-align: center; }
    .compact .sheet-grip .action-reason .ms-sr-only { position: static; clip-path: none; margin: 0; }
    /* At peek the sheet body that says why is hidden, so the action bar says it. */
    .mobile-sheet[data-detent="peek"] .action-reason .ms-sr-only { position: static; clip-path: none; margin: 0; white-space: normal; }
    .compact .sheet-grip .action-reason { flex-basis: 100%; order: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* A reason that offers its own fix wraps, so the button stays in reach. */
    .compact .sheet-grip .action-reason:has(.ms-btn) { white-space: normal; }
    .compact .sheet-grip .action-reason:has(> .ms-btn:only-child:not(.action-jump)) { display: flex; align-items: center; justify-content: center; gap: var(--ms-space-2); }
    /* The status then shares the action's row, which keeps the tab bar on screen. */
    .compact .sheet-grip:has(.action-reason .ms-btn) > .now-bar:not(:has(button)) { flex: 1 1 8rem; }
    .paired > .ms-btn[data-dialog-launcher="discardDraft"]:only-of-type { grid-column: 1 / -1; }
    .paired .action-reason { grid-column: 1 / -1; order: 1; }
    .paired > .ms-btn--primary ~ .ms-btn { grid-column: 1 / -1; }
    .compact .action-summary { display: none; }
    .action-summary { margin: 0; overflow: hidden; color: var(--ms-text-quiet); font: var(--ms-t-meta); text-overflow: ellipsis; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    /* A landscape phone keeps the bar to its button. */
    @media (max-height: 479px) { .action-summary { display: none; } }

    .action-jump { text-decoration: underline; }


    :is(.narrow, [data-workflow="areaReview"]) .panel-back { inline-size: var(--ms-control); padding-inline: 0; }
    :is(.narrow, [data-workflow="areaReview"]) .panel-back .ms-btn__label {
      position: absolute;
      overflow: hidden;
      inline-size: 1px;
      block-size: 1px;
      margin: -1px;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    /* A landscape phone's side panel has room for the arrow or the page's name, not both names. */
    @media (max-height: 479px) {
      .panel-back { inline-size: var(--ms-control); padding-inline: 0; }
      .panel-back .ms-btn__label { display: none; }
    }

    /* Draw controls arrive with the workflow and draw-tool chunks. */
    .narrow .draw-tools--grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)) auto; gap: var(--ms-space-1); padding: 0; }
    .narrow .draw-tools--grid[data-zone="true"] { grid-template-columns: repeat(12, minmax(0, 1fr)); }
    .narrow .draw-tools--grid .ms-btn {
      flex-direction: column;
      gap: var(--ms-space-1);
      min-inline-size: var(--ms-control);
      min-block-size: var(--ms-control);
      padding: var(--ms-space-1);
      border-color: var(--ms-line);
      font: var(--ms-t-meta);
    }
    .narrow .draw-tools--grid[data-zone="true"] .ms-btn { grid-column: span 4; }
    .narrow .draw-tools--grid[data-zone="true"] .ms-btn[data-tool] { grid-column: span 3; }
    @media (max-width: 359px), (max-height: 479px) {
      .narrow .draw-tools--grid .ms-btn__label { position: absolute; overflow: hidden; inline-size: 1px; block-size: 1px; clip-path: inset(50%); }
    }
    @media (max-height: 479px) {
      .narrow .draw-tools--grid, .narrow .draw-tools--grid[data-zone="true"] { display: flex; overflow-x: auto; }
      .narrow .draw-tools--grid .ms-btn { flex: none; inline-size: var(--ms-control); padding-inline: 0; }
    }
    .compact [data-detent="peek"] .sheet-tools .panel-top { padding: 0; }
    .compact [data-detent="peek"] .sheet-tools .panel-heading {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }

    .narrow .sheet-precision { display: block; margin-block-end: var(--ms-space-2); }
    .narrow .sheet-tools { display: block; padding-block: var(--ms-space-1) var(--ms-space-2); }
    .sheet-tools > :is(.loading, .problem) { margin-block-end: var(--ms-space-2); }
    .compact .sheet-tools { padding-block: var(--ms-space-1) 0; }
    .sheet-tools .panel-top { max-block-size: none; padding-block: 0 var(--ms-space-2); }
    .sheet-tools .panel-heading h2 { flex: 0 1 auto; font: var(--ms-t-head); overflow-wrap: anywhere; }

`;
