import { css } from "lit";

// Shell rules for markup that renders only once the workflow chunk is ready
// (the Back button, the action bar's summary and jump, the grip's Back
// column and the sheet's brush settings). The discard dialog stays with the shell:
// a Draw draft can be dirty while this chunk failed. The shell adopts them with its
// own styles when the chunk loads, so startup does not carry them.
export const shellWorkflowStyles = css`
    .ms-btn--primary[aria-disabled="true"] { --ms-local: var(--ms-surface-sunken); color: var(--ms-text); background: var(--ms-local); border-color: transparent; }
    .narrow .panel-top { max-block-size: 50%; padding-block-start: var(--ms-space-1); overflow: auto; overscroll-behavior: contain; }
    .compact .sheet-grip .action-bar { display: contents; }
    .compact .sheet-grip .ms-btn--block { inline-size: auto; min-block-size: var(--ms-control); }

    .workflow > .action-bar { flex: none; }
    .action-bar { display: grid; gap: var(--ms-space-2); margin-block-start: auto; padding-block-start: var(--ms-space-4); }
    .narrow .mobile-sheet .action-bar { flex: none; margin-block-start: 0; padding-block-start: var(--ms-space-2); }

    .panel-heading { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; }
    .panel-heading h2 { flex: 1; margin: 0; min-inline-size: 0; font: var(--ms-t-title); }
    .panel-heading h2:focus { outline: none; }
    .panel-heading h2:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 4px; border-radius: var(--ms-radius-xs); }


    .workflow {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-block-size: 0;
      padding: var(--ms-space-4);
      overflow: hidden;
    }
    .workflow-body { flex: 1; min-block-size: 0; overflow: auto; overscroll-behavior: contain; }


    /* Keep room and plan headings intact. Only routine battery status yields space. */
    .mobile-sheet:is([data-workflow="rooms"], [data-workflow="plan"]):not([data-detent="peek"]) .now-bar:has(.battery-ring):not(:has(button)) { display:none; }
    .mobile-sheet .sheet-panel > .panel-top,
    .mobile-sheet[data-workflow="plans"] .sheet-grip { flex-shrink: 0; }
    .root:not(.compact) .inspector[data-workflow="rooms"] .action-reason:has(.ms-sr-only) { position: absolute; }

    /* Back and the title already identify an open picker. Restore Done when collapsed. */
    .narrow .workspace:not(.full-map):has(.mobile-sheet[data-workflow="rooms"]:not([data-detent="peek"])) .map-canvas::part(room-mode) { display:none; }
    .inspector[data-workflow="rooms"] .action-bar:has(.ms-btn--secondary) { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); }
    .inspector[data-workflow="rooms"] .action-bar .ms-btn--secondary { background: transparent; border-color: transparent; padding-inline: var(--ms-space-1); font: var(--ms-t-meta); }
    .inspector[data-workflow="rooms"] .panel-heading .ms-btn--icon { background: transparent; border-color: transparent; }
    .inspector[data-workflow="rooms"] [data-notice-slot]:has(.notice) { margin-block-end: var(--ms-space-2); }
    .inspector[data-workflow="rooms"] .action-bar > :is(.action-summary, .action-reason) { grid-column: 1 / -1; }
    .mobile-sheet:is([data-workflow="rooms"], [data-workflow="plan"]) .panel-heading { margin-block-end: var(--ms-space-1); }

    /* The map already shows its saved date above the half-height sheet. */
    .mobile-sheet[data-workflow="history"][data-detent="half"]:has([saved-status]) .now-bar:not(:has(button)) { display:none; }
    .narrow .mobile-sheet[data-workflow="photos"][data-detent="half"] { block-size: min(68%, 36rem); }
    /* The Clean bar: one row that wraps, never truncates, at 320 px and 400% zoom. */
    .clean-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 5.5rem), 1fr)); gap: var(--ms-space-2); margin: 0 0 var(--ms-space-1); }
    .clean-bar .ms-btn { min-inline-size: 0; flex-direction: column; align-items: start; justify-content: start; text-align: start; white-space: normal; overflow-wrap: anywhere; padding: var(--ms-space-2); border-radius: var(--ms-radius-md); }
    .clean-bar .ms-btn--secondary { border-color: transparent; }
    .clean-bar .ms-btn--secondary:not([aria-disabled]) .ms-icon { color: var(--ms-resolved-indicator, var(--ms-accent)); }
    @container (max-width: 359px) { .clean-bar .ms-btn { padding: var(--ms-space-1); } }
    .home-actions { display: flex; margin: 0 0 var(--ms-space-4); }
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
    .panel-heading bdi { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .panel-description { margin: var(--ms-space-1) 0 var(--ms-space-4); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
    .panel-heading { margin-block-end: var(--ms-space-2); }
    .mobile-sheet[data-workflow="none"] .panel-heading:has(> .ms-sr-only:only-child) { margin-block-end: 0; }
    .queue [aria-current="step"] .ms-row__lead {
      background: var(--ms-resolved-accent-fill, var(--ms-accent)); color: var(--ms-resolved-on-accent-fill, var(--ms-on-accent));
    }
    .queue [data-chosen] { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -2px; }

    .queue .ms-field { display: grid; gap: var(--ms-space-1); font: var(--ms-t-meta); }
    .queue-change-heading { margin: 0; font: inherit; }
    .queue-change-heading .ms-btn { inline-size: 100%; justify-content: start; gap: var(--ms-space-2); }
    .queue-change { display: grid; gap: var(--ms-space-2); }
    .queue-change[hidden] { display: none; }

    /* minmax(0, 1fr): a card's one-line name must not widen the column. */
    .quick-actions { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ms-space-2); }
    .narrow .clean-bar:has(~ .home-shortcuts):not(:has(~ .home-shortcuts-heading)) { margin-block-end: var(--ms-space-3); }
    .narrow .home-shortcuts:last-child { margin-block-end: var(--ms-space-2); }
    .home-shortcuts-heading { display: flex; align-items: center; justify-content: space-between; min-block-size: var(--ms-control-sm); margin-block: 0 var(--ms-space-1); }
    /* The heading already provides space between these two groups. */
    .narrow .clean-bar:has(~ .home-shortcuts-heading),
    .narrow .home-shortcuts-heading { margin-block-end: 0; }
    .home-shortcuts-heading h3 { margin: 0; }
    .home-shortcuts .shortcut { --ms-local: var(--ms-surface-card); display: grid; grid-template-rows: 1fr auto; gap: var(--ms-space-2); align-items: stretch; min-inline-size: 0; padding: var(--ms-space-2); }
    .home-shortcuts article.shortcut { position: relative; isolation: isolate; grid-template: auto / minmax(0, 1fr) auto; align-items: center; gap: var(--ms-space-1); padding: var(--ms-space-1); }
    .narrow .home-shortcuts article.shortcut { padding: var(--ms-space-2); }
    .narrow .home-shortcuts article.shortcut:not(:only-child, .runnable) { padding: 2px var(--ms-space-2); min-block-size: 3.25rem; }
    .narrow .home-shortcuts article:not(:only-child) .shortcut-open { padding-block: 2px; min-block-size: var(--ms-control); align-items: center; }
    .home-shortcuts article:not(.runnable) .shortcut-open::after { content: ""; position: absolute; inset: 0; }
    .home-shortcuts article.shortcut > .ms-btn { position: relative; z-index: 1; }
    .home-shortcuts article.shortcut.runnable { padding: 0; border-color: transparent; min-block-size: 3.25rem; gap: 0; }
    .runnable .shortcut-run { --ms-local: inherit; min-inline-size: 0; min-block-size: 3rem; align-self: stretch; padding: var(--ms-space-2) var(--ms-space-3); }
    .shortcut-run .run-label { font-weight: var(--ms-w-medium); overflow-wrap: anywhere; }
    .home-shortcuts article.runnable .shortcut-open { align-items: center; color: var(--ms-text-quiet); min-inline-size: 3rem; min-block-size: 3rem; }
    .home-shortcuts article.runnable .shortcut-open .ms-icon { inline-size: 1.125rem; block-size: 1.125rem; }
    .home-shortcuts .shortcut-open { position: static; --ms-local: inherit; align-items: start; padding: var(--ms-space-1); }
    .shortcut:not(.runnable) > .ms-btn { border-color: transparent; background: color-mix(in srgb, var(--ms-accent) 12%, var(--ms-local)); }
    .home-shortcuts .shortcut-edit {
      grid-template: auto / auto minmax(0, 1fr) auto; align-items: center;
      min-block-size: 3.25rem; padding: 2px var(--ms-space-1); gap: var(--ms-space-1);
    }
    .shortcut-grip { display: grid; place-items: center; inline-size: var(--ms-control); min-block-size: var(--ms-control);
      touch-action: none; user-select: none; cursor: grab; }
    .shortcut-edit[data-dragging] { z-index: 1; border-color: var(--ms-accent); box-shadow: 0 3px 12px rgb(0 0 0 / 15%); }
    .shortcut-edit[data-dragging] .shortcut-grip { cursor: grabbing; }
    .shortcut-order { display: flex; }
    .pins-error { grid-column: 1 / -1; }
    .quick-actions .card-title { display: flex; gap: var(--ms-space-1) var(--ms-space-2); align-items: center; min-inline-size: 0; }
    .quick-actions .card-name { min-inline-size: 0; overflow-wrap: anywhere; }
    .quick-actions .card-title .ms-chip { flex: none; }
    .quick-actions .card-lines { display: block; margin-block-start: 0.125rem; color: var(--ms-text); font: var(--ms-t-meta); }
    .quick-actions .ms-row[aria-disabled="true"] .card-lines { color: var(--ms-text-disabled); }
    /* A held shortcut's reason is the one thing that says why: readable text. */
    .quick-actions .shortcut-run[aria-disabled="true"], .quick-actions .shortcut-run .line[data-tone="warning"] { color: var(--ms-text); border-color: transparent; }
    .quick-actions .shortcut-run[aria-disabled="true"] .run-label { color: var(--ms-text-disabled); }
    @media (forced-colors: active) {
      .clean-bar .ms-btn--secondary, .home-shortcuts article.shortcut.runnable, .home-shortcuts .shortcut, .shortcut > .ms-btn { border-color: ButtonBorder; }
    }
    .quick-actions .line { display: block; padding-inline-start: 1.25rem; text-indent: -1.25rem; }
    .quick-actions .line .ms-icon { display: inline-block; inline-size: 1rem; block-size: 1rem; margin-inline-end: var(--ms-space-1); vertical-align: -0.1875rem; color: var(--ms-resolved-indicator, var(--ms-accent)); }
    .quick-actions .line[data-tone="warning"] .ms-icon { color: var(--ms-warning); }
    .pins-error { margin: 0; padding: var(--ms-space-3); color: var(--ms-text-quiet); font: var(--ms-t-meta); }

    .paired { grid-template-columns: 1fr 1fr; align-items: center; }
    .action-reason { margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); text-align: center; }
    .compact .sheet-grip .action-reason .ms-sr-only { position: static; clip-path: none; margin: 0; }
    .compact .sheet-grip .action-reason { flex-basis: 100%; order: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .paired > .ms-btn[data-dialog-launcher="discardDraft"]:only-of-type { grid-column: 1 / -1; }
    .paired .action-reason { grid-column: 1 / -1; order: 1; }
    .compact .action-summary { display: none; }
    .action-summary { margin: 0; overflow: hidden; color: var(--ms-text-quiet); font: var(--ms-t-meta); text-overflow: ellipsis; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    /* A landscape phone keeps the bar to its button. */
    @media (max-height: 479px) { .action-summary { display: none; } }

    .action-jump { text-decoration: underline; }


    .narrow .panel-back { inline-size: var(--ms-control); padding-inline: 0; }
    .narrow .panel-back .ms-btn__label {
      position: absolute;
      overflow: hidden;
      inline-size: 1px;
      block-size: 1px;
      margin: -1px;
      clip-path: inset(50%);
      white-space: nowrap;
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
