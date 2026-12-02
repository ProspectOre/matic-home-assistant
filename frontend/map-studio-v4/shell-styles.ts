import { css } from "lit";
import { base, tokens } from "./tokens";
import { controls } from "./controls";

// Shell layout and responsive surfaces. Interaction state stays in shell.ts.
export const shellStyles = [tokens, base, controls, css`
    :host {
      display: block;
      min-inline-size: 0;
      min-block-size: 0;
      block-size: 100%;
      color: var(--ms-text);
      background: var(--ms-surface-app);
      font-family: var(--ms-font);
      container-type: size;
    }

    /* Fixed layout widths also hold when HA uses a different root font size. */
    .root { --ms-inspector: 360px; position: relative; min-block-size: 0; block-size: 100%; }
    /* The compact inspector, 768 to 1023 px landscape. */
    @container (max-width: 1023px) { .root { --ms-inspector: 320px; } }

    .skip-link:focus {
      position: absolute;
      z-index: 40;
      inset-block-start: calc(var(--ms-space-2) + var(--ms-safe-top));
      inset-inline-start: var(--ms-space-2);
    }

    .app {
      display: grid;
      grid-template-rows: calc(3.5rem + var(--ms-safe-top)) minmax(0, 1fr);
      block-size: 100%;
      background: var(--ms-surface-app);
    }
    .app-bar {
      color: var(--ms-bar-text);
      --ms-local: var(--ms-surface-bar);
      position: relative;
      z-index: 12;
      display: flex;
      align-items: center;
      gap: var(--ms-space-2);
      min-inline-size: 0;
      padding-block-start: var(--ms-safe-top);
      padding-inline: max(var(--ms-space-3), var(--ms-safe-left)) max(var(--ms-space-3), var(--ms-safe-right));
      border-block-end: 1px solid var(--ms-line);
      background: var(--ms-local);
      box-shadow: var(--ms-shadow-1);
    }

    .app-bar > .ms-btn, .app-bar > .overflow-wrap > .ms-btn { color: var(--ms-bar-text); }
    .app-bar > .ms-btn:focus-visible, .app-bar > .overflow-wrap > .ms-btn:focus-visible { outline-color: var(--ms-bar-text); }

    .ms-select[slot="floor"] { inline-size: auto; max-inline-size: 9rem; }
    .robot-name { display: grid; justify-items: start; align-content: center; gap: 0; min-inline-size: 0; max-inline-size: 12rem; }
    .robot-name > small { font: var(--ms-t-meta); }
    .robot-name > bdi { max-inline-size: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }


    /* The title keeps its own width: the robot's name beside it takes
       the rest of the bar and ends in an ellipsis. */
    .title {
      flex: none;
      overflow: hidden;
      min-inline-size: min-content;
      margin: 0;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--ms-t-head);
    }

    .spacer { flex: 1; }

    .overflow-wrap { position: relative; }
    .narrow .overflow { padding-inline: 4px; font-size: .75rem; }

    .workspace {
      position: relative;
      display: grid;
      grid-template-columns: minmax(0, 1fr) var(--ms-inspector);
      min-inline-size: 0;
      min-block-size: 0;
    }

    .workspace.full-map { grid-template-columns: minmax(0, 1fr); }
    .workspace.full-map .inspector,
    .workspace.full-map .mobile-sheet,
    .workspace.full-map .sheet-scrim { display: none; }

    .canvas { position: relative; min-inline-size: 0; min-block-size: 0; }
    .map-canvas { block-size: 100%; }

    .inspector {
      --ms-local: var(--ms-surface-card);
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
      min-block-size: 0;
      border-inline-start: 1px solid var(--ms-line);
      background: var(--ms-local);
    }

    /* The Now bar: the inspector's head, the top of the phone sheet and the Full map pill. */
    .now-bar { display: flex; flex: 1; flex-wrap: wrap; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; }
    .now-copy { flex: 1 1 8rem; min-inline-size: 0; }
    .now-title, .now-detail { display: block; overflow-wrap: anywhere; }
    .now-title { font: var(--ms-t-head); }
    .now-bar > .ms-btn { flex: none; }
    .inspector > .now-bar { flex: none; padding: var(--ms-space-3) var(--ms-space-4); border-block-end: 1px solid var(--ms-line); }
    /* The spaces: a tab list under the wide Now bar, a tab bar at the foot of the phone sheet. */
    .space-tabs { flex: none; margin: var(--ms-space-3) var(--ms-space-4) 0; }
    .ms-tabbar { display: flex; flex: none; border-block-start: 1px solid var(--ms-line); }
    .ms-tabbar > .ms-btn { flex: 1 1 0; flex-direction: column; gap: 0; color: var(--ms-text-quiet); }
    .ms-tabbar > [aria-current="page"] { --ms-local: color-mix(in srgb, var(--ms-accent) 12%, var(--ms-surface-card)); color: var(--ms-text); background: var(--ms-local); }

    .workflow {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-block-size: 0;
      padding: var(--ms-space-4);
      overflow: hidden;
    }
    .workflow-body { flex: 1; min-block-size: 0; overflow: auto; overscroll-behavior: contain; }
    .panel-top:focus-visible, .sheet-body:focus-visible, .workflow-body:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -2px; }
    .workflow > .action-bar { flex: none; }

    .panel-heading { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; }
    .panel-heading h2 { flex: 1; margin: 0; min-inline-size: 0; font: var(--ms-t-title); }
    .panel-heading bdi { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .panel-heading h2:focus { outline: none; }
    .panel-heading h2:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 4px; border-radius: var(--ms-radius-xs); }
    .panel-description { margin: var(--ms-space-1) 0 var(--ms-space-4); color: var(--ms-text-quiet); font: var(--ms-t-meta); }

    /* Notice slot and toast: the
       text stays --ms-text on the tone's tint; the glyph carries the tone. */
    .notice {
      --notice-tone: var(--ms-accent);
      --ms-local: color-mix(in srgb, var(--notice-tone) 12%, var(--ms-surface-card));
      display: flex;
      gap: var(--ms-space-2);
      align-items: center;
      padding-inline-start: var(--ms-space-3);
      border-radius: var(--ms-radius-md);
      background: var(--ms-local);
      color: var(--ms-text);
      font: var(--ms-t-meta);
    }
    .notice[data-tone="success"] { --notice-tone: var(--ms-success); }
    .notice[data-tone="warning"] { --notice-tone: var(--ms-warning); }
    .notice[data-tone="error"] { --notice-tone: var(--ms-danger); }
    .notice > .ms-icon { color: var(--notice-tone); }
    .notice > .ms-btn { flex: none; }
    .notice-text { flex: 1; min-inline-size: 0; padding-block: var(--ms-space-2); }
    [data-notice-slot] { margin-block-start: var(--ms-space-3); }
    /* One placement: centred in the map canvas, --ms-toast-offset up. */
    .notice-toast {
      position: absolute;
      z-index: 10;
      inset-inline: 0;
      inset-block-end: var(--ms-toast-offset);
      inline-size: fit-content;
      max-inline-size: min(28rem, calc(100% - 2 * var(--ms-space-3)));
      margin-inline: auto;
      box-shadow: var(--ms-shadow-2);
    }
    .notice-toast[hidden] { display: none; }

    /* minmax(0, 1fr): a card's one-line name must not widen the column. */
    .quick-actions { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ms-space-2); }
    .quick-actions.home-shortcuts { grid-template-columns: minmax(0, 1fr); border: 0; gap: var(--ms-space-2); }
    .home-shortcuts .shortcut { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--ms-space-2); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-lg); padding: var(--ms-space-2); }
    .home-shortcuts .shortcut-open { min-inline-size: 44px; min-block-size: 44px; display: flex; align-items: center; gap: var(--ms-space-2); padding: 0; border: 0; background: transparent; color: inherit; text-align: start; font: inherit; }
    .home-shortcuts .shortcut-open .ms-row__body { min-inline-size: 0; }
    .home-shortcuts .shortcut > .ms-btn { min-block-size: 2.75rem; }
    @media (min-width: 600px) { .quick-actions.home-shortcuts { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .quick-actions .ms-row__body small { color: var(--ms-text-quiet); }
    /* A demoted card reads in the disabled colour; it stays in place and
       focusable, described by the one home reason. */
    .quick-actions .ms-row[aria-disabled="true"] { --ms-local: var(--ms-surface-sunken); }
    .quick-actions .ms-row[aria-disabled="true"] .ms-row__lead { color: var(--ms-text-disabled); background: color-mix(in srgb, var(--ms-text) 6%, var(--ms-local)); }
    .quick-actions .ms-row[aria-disabled="true"] :is(strong, small) { color: var(--ms-text-disabled); }
    /* The Clean bar: one row that wraps, never truncates, at 320 px and 400% zoom. */
    .clean-bar { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); margin: 0 0 var(--ms-space-4); }
    .clean-bar small { display: block; font: var(--ms-t-meta); }
    .clean-bar .ms-btn { flex: 1 1 auto; white-space: normal; }
    .home-actions { display: flex; margin: 0 0 var(--ms-space-4); }
    .home-schedule { inline-size: 100%; margin-block-start: var(--ms-space-3); text-align: start; }
    .queue { display: grid; gap: var(--ms-space-2); margin: 0 0 var(--ms-space-4); }
    .queue .ms-field { display: grid; gap: var(--ms-space-1); font: var(--ms-t-meta); }
    .problem { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-4); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); }
    .problem p, .loading { margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
    .problem .ms-btn { justify-self: start; text-decoration: none; }

    .action-bar { display: grid; gap: var(--ms-space-2); margin-block-start: auto; padding-block-start: var(--ms-space-4); }
    .action-reason { margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); text-align: center; }
    .paired { grid-template-columns: 1fr 1fr; align-items: center; }
    .paired .action-reason { grid-column: 1 / -1; order: 1; }
    .ms-btn--primary[aria-disabled="true"] { --ms-local: var(--ms-surface-sunken); color: var(--ms-text); background: var(--ms-local); border-color: transparent; }

    .now-pill {
      --ms-local: var(--ms-surface-card);
      position: absolute;
      z-index: 9;
      inset-inline-end: var(--ms-space-3);
      inset-block-end: max(var(--ms-space-3), var(--ms-safe-bottom));
      display: flex;
      /* One row, content-sized: the status shrinks before anything wraps. */
      flex-wrap: nowrap;
      gap: var(--ms-space-3);
      align-items: center;
      inline-size: fit-content;
      max-inline-size: calc(100% - 1.5rem);
      padding: var(--ms-space-3);
      background: var(--ms-local);
    }
    .now-pill .now-copy { flex: 0 1 auto; }
    .now-exit { flex: none; gap: var(--ms-space-1); }

    .sheet-scrim { display: none; }
    .sheet-grip, .sheet-tools { display: none; }

    /* Programmatic focus after a workflow change is for assistive tech; a ring on a heading reads as a control. */
    h2[tabindex="-1"]:focus { outline: 0; }
    .narrow .app { grid-template-rows: calc(3.35rem + var(--ms-safe-top)) minmax(0, 1fr); }
    .narrow .workspace { grid-template-columns: minmax(0, 1fr); }
    .narrow .inspector { border-inline-start: 0; }
    .narrow .mobile-sheet {
      position: absolute;
      z-index: 7;
      inset-inline: 0;
      inset-block-end: 0;
      display: flex;
      flex-direction: column;
      block-size: auto;
      max-block-size: calc(100% - 2rem);
      padding: 0 max(var(--ms-space-3), var(--ms-safe-right)) max(var(--ms-space-3), var(--ms-safe-bottom)) max(var(--ms-space-3), var(--ms-safe-left));
      border-start-start-radius: var(--ms-radius-lg);
      border-start-end-radius: var(--ms-radius-lg);
      box-shadow: 0 -8px 26px rgb(0 0 0 / 14%);
      overflow: hidden;
      transition: block-size var(--ms-d2) var(--ms-ease-out);
      will-change: transform;
    }
    /* SheetController #detentHeights (sheet-controller.ts) mirrors these detents for drag snapping. */
    /* Half keeps its content's room and adds the tab bar's: a control (2.75rem) and its 1px rule. */
    .narrow .mobile-sheet[data-detent="half"] { block-size: calc(min(56%, 30rem) + 2.75rem + 1px); }
    .narrow .mobile-sheet[data-detent="full"] { block-size: min(92%, calc(100% - 9rem)); }
    .narrow .mobile-sheet.dragging,
    .narrow .mobile-sheet.instant { transition: none; }
    .narrow .mobile-sheet[data-detent="peek"] .sheet-panel { display: none; }

    .narrow .sheet-grip {
      position: relative;
      display: flex;
      gap: var(--ms-space-1);
      align-items: center;
      min-block-size: var(--ms-control);
      padding-block: var(--ms-space-3) var(--ms-space-1);
      touch-action: none;
      cursor: grab;
      user-select: none;
      -webkit-user-select: none;
    }
    .narrow .sheet-grip:active { cursor: grabbing; }
    /* The step buttons are compact in the grip but still touch targets:
       full control height (44px) on a phone, not the 36px --sm size. */
    .narrow .sheet-grip .ms-btn--sm { min-block-size: var(--ms-control); min-inline-size: var(--ms-control); }
    .narrow .sheet-handle {
      position: absolute;
      inset-block-start: var(--ms-space-1);
      inset-inline-start: 50%;
      inline-size: 2.5rem;
      block-size: 0.25rem;
      border-radius: var(--ms-radius-pill);
      background: var(--ms-line-strong);
      transform: translateX(-50%);
    }
    .narrow .sheet-tools { display: block; padding-block: var(--ms-space-1) var(--ms-space-2); }
    .sheet-tools > :is(.loading, .problem) { margin-block-end: var(--ms-space-2); }
    .narrow .sheet-panel { display: flex; flex: 1; flex-direction: column; min-block-size: 0; }
    /* On a short sheet the pinned heading and notice give the body at least half. */
    .narrow .panel-top { max-block-size: 50%; padding-block-start: var(--ms-space-1); overflow: auto; overscroll-behavior: contain; }
    .narrow .sheet-body { flex: 1; min-block-size: 0; padding-block-end: var(--ms-space-1); overflow: auto; overscroll-behavior: contain; }
    .narrow .mobile-sheet .action-bar { flex: none; margin-block-start: 0; padding-block-start: var(--ms-space-2); }
    .narrow .title { font: var(--ms-t-body); }
    .narrow .ms-select[slot="floor"] { max-inline-size: 7rem; }
    .narrow .robot-name { flex: 0 1 auto; min-inline-size: max(var(--ms-control), 7ch); max-inline-size: 8rem; padding-inline: 0; }
    .narrow .robot-name > bdi { min-inline-size: 0; max-inline-size: 3rem; }
    .narrow .now-pill { inset-inline-start: var(--ms-space-3); inline-size: auto; max-inline-size: none; }
    .narrow .now-exit { min-inline-size: var(--ms-control); padding-inline: var(--ms-space-2); }
    .narrow .workspace.full-map .mobile-sheet { display: none; }
    .narrow .sheet-scrim {
      position: absolute;
      z-index: 3;
      inset: 0;
      inset-block-end: var(--map-sheet-offset, 0px);
      display: block;
      border: 0;
      background: color-mix(in srgb, #000 18%, transparent);
      cursor: pointer;
    }
    .narrow .sheet-scrim:focus-visible { outline: 3px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -3px; }

    @media (forced-colors: active) {
      .now-pill, .mobile-sheet, .problem, .notice { border: 1px solid CanvasText; }
      .sheet-handle { background: CanvasText; }
    }

    @media (prefers-reduced-motion: reduce) {
      .narrow .mobile-sheet { transition: none; }
    }
    /* Compact sheet, height < 480: a 48 px bar, peek
       and full, and the action bar in the grip row with its reason under it. */
    .compact .app { grid-template-rows: calc(3rem + var(--ms-safe-top)) minmax(0, 1fr); }
    .compact .mobile-sheet[data-detent="full"] { block-size: 72%; }
    .compact .sheet-grip { display: flex; flex-wrap: wrap; }
    .compact .sheet-grip .action-bar { display: contents; }
    .compact .sheet-grip .ms-btn--block { inline-size: auto; min-block-size: var(--ms-control); }
    .compact .sheet-grip .action-reason { flex-basis: 100%; order: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* On a short, narrow phone the status takes its own row above the actions,
       which then fit on one row. */
    .compact .sheet-grip { container-type: inline-size; row-gap: 0; }
    .compact .sheet-grip > .now-bar { flex: 1 1 10rem; }
    @container (max-width: 30rem) {
      .compact .sheet-grip > .now-bar { flex-basis: 100%; }
    }
    /* The Now bar's status and detail share one line when they fit, so peek keeps the map. */
    .compact .now-copy { display: flex; flex-wrap: wrap; column-gap: var(--ms-space-2); align-items: baseline; }
    .compact .now-title { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
    .compact .action-summary { display: none; }
    /* Draw at peek: the grip row and one 44 px tool row. */
    .compact .sheet-tools { padding-block: var(--ms-space-1) 0; }
  `];
