import { css } from "lit";
import { base, tokens } from "./tokens";
import { controls } from "./controls";

// Shell layout and responsive surfaces. Interaction state stays in shell.ts.
/** The status bar and notices, for the shell and the dashboard card. */
export const statusStyles = css`
    /* The Now bar: the inspector's head, the top of the phone sheet, the Full map pill and the dashboard card. */
    .now-bar { display: flex; flex: 1; flex-wrap: wrap; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; }
    .battery-ring { inline-size: 2.5rem; }
    .now-copy { flex: 1 1 8rem; min-inline-size: 0; }
    .now-title, .now-detail { display: block; overflow-wrap: anywhere; }
    .now-title { font: var(--ms-t-head); }
    .now-bar > .ms-btn { flex: none; }
    .now-actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); min-inline-size: 0; }
    /* Notice slot and toast: the
       text and card stay plain; the glyph alone carries the tone. */
    .notice {
      --ms-local: var(--ms-surface-card);
      display: flex;
      gap: var(--ms-space-2);
      align-items: center;
      padding-inline-start: var(--ms-space-3);
      border-radius: var(--ms-radius-md);
      background: var(--ms-local);
      color: var(--ms-text-quiet);
      font: var(--ms-t-meta);
    }
    .notice strong { display: block; color: var(--ms-text); font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
    .notice > .ms-icon { --ms-icon: 1.5rem; color: var(--ms-accent); }
    .notice > .ms-btn { flex: none; }
    .notice[data-tone="warning"] > .ms-icon { color: var(--ms-warning); }
    .notice[data-tone="error"] > .ms-icon { color: var(--ms-danger); }
    .notice[data-tone="success"] > .ms-icon { color: var(--ms-success); }
    .notice-text { flex: 1; min-inline-size: 0; padding-block: var(--ms-space-2); }
`;

export const shellStyles = [tokens, base, controls, statusStyles, css`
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
    .root { --ms-inspector: calc(380px + var(--ms-safe-end)); position: relative; min-block-size: 0; block-size: 100%; }
    /* The compact inspector, 640 to 1023 px landscape. */
    @container (max-width: 1023px) { .root { --ms-inspector: calc(320px + var(--ms-safe-end)); } }

    .skip-link:focus {
      position: absolute;
      z-index: 40;
      inset-block-start: calc(var(--ms-space-2) + var(--ms-safe-top));
      inset-inline-start: var(--ms-space-2);
    }

    .app {
      --ms-app-bar-height: 3.5rem;
      display: grid;
      grid-template-rows: calc(var(--ms-app-bar-height) + var(--ms-safe-top)) minmax(0, 1fr);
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
      gap: min(var(--ms-space-2), 2vi);
      min-inline-size: 0;
      padding-block-start: var(--ms-safe-top);
      padding-inline: max(var(--ms-space-3), var(--ms-safe-start)) max(var(--ms-space-3), var(--ms-safe-end));
      border-block-end: 1px solid var(--ms-line);
      background: var(--ms-local);
      box-shadow: var(--ms-shadow-1);
    }

    .app-bar > .ms-btn { color: var(--ms-bar-text); }
    .app-bar > .ms-btn:focus-visible { outline-color: var(--ms-bar-text); }

    .ms-select[slot="floor"] { inline-size: auto; max-inline-size: 9rem; }
    .robot-name { padding-inline: 0; max-inline-size: min(12rem, 40%); }
    .robot-name > bdi { margin-inline-end: var(--ms-space-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .robot-name:has(bdi) { padding-inline-start: var(--ms-space-2); }

    .title {
      overflow: hidden;
      min-inline-size: 0;
      margin: 0;
      margin-inline-end: auto;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--ms-t-head);
    }

    .title .ms-btn { max-inline-size: 100%; padding: 0; gap: var(--ms-space-1); color: inherit; font: inherit; }
    .title .ms-btn:focus-visible { outline-color: currentColor; outline-offset: -2px; }
    .title span { overflow: hidden; text-overflow: ellipsis; }

    .workspace {
      position: relative;
      display: grid;
      grid-template-columns: minmax(0, 1fr) var(--ms-inspector);
      min-inline-size: 0;
      min-block-size: 0;
    }

    .workspace.full-map { grid-row: 1 / -1; --ms-map-top: var(--ms-safe-top); }
    .workspace.full-map, .narrow .workspace { grid-template-columns: minmax(0, 1fr); }
    .workspace.full-map :is(.inspector, .sheet-scrim) { display: none; }

    .canvas { position: relative; min-inline-size: 0; min-block-size: 0; }
    .map-canvas { block-size: 100%; }

    .inspector {
      --ms-local: color-mix(in srgb, var(--ms-surface-card) 95%, var(--ms-text));
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
      min-block-size: 0;
      padding-block-end: var(--ms-safe-bottom);
      padding-inline-end: var(--ms-safe-end);
      border-inline-start: 1px solid var(--ms-line);
      background: var(--ms-local);
    }
    /* The panel covers that edge, so the map beside it needs no inset there. */
    .wide .workspace:not(.full-map) .canvas { --ms-no-end: 0px; }

    .compact .battery-ring { display: none; }
    .inspector > .now-bar, .sheet-grip > .now-bar { --ms-local: var(--ms-surface-card); border-radius: var(--ms-radius-md); background: var(--ms-local); padding: var(--ms-space-2) var(--ms-space-3); }
    /* The spaces: a tab list under the wide Now bar, a tab bar at the foot of the phone sheet. */
    .inspector > .now-bar, .space-tabs { flex: none; margin: var(--ms-space-3) var(--ms-space-4) 0; }
    /* A tab is never narrower than its name. At 200% text the wide tabs wrap, and a phone's stop growing where four just fit. */
    .space-tabs[role="tablist"] { flex-wrap: wrap; border: 0; background: transparent; }
    .space-tabs > .ms-btn { min-inline-size: max-content; padding-inline: 4px; }
    .ms-tabbar { --ms-local: var(--ms-surface-card); background: var(--ms-local); display: flex; flex: none; border-block-start: 1px solid var(--ms-line); }
    .ms-tabbar > .ms-btn { min-inline-size: max-content; padding-inline: 2px; flex: 1 1 0; flex-direction: column; gap: 0; color: var(--ms-text-quiet); font-size: min(15rem / 14, 6.6cqi); }
    .ms-tabbar .ms-icon { inline-size: min(3rem, 16cqi); block-size: 1.5rem; padding: 2px 14px; border-radius: var(--ms-radius-pill); }
    .ms-tabbar > [aria-current="page"] .ms-icon { color: var(--ms-text); background: color-mix(in srgb, var(--ms-accent) 16%, var(--ms-local)); }

    /* The panel beside the map renders before any workflow chunk, so its spacing loads with the shell. */
    .workflow { display: flex; flex: 1; flex-direction: column; min-block-size: 0; padding: var(--ms-space-4); overflow: hidden; }
    .workflow-body { flex: 1; min-block-size: 0; overflow: auto; overscroll-behavior: contain; }
    /* Height < 480, beside the map: tighter edges, and the status stays in view
       while the panel scrolls if large text leaves its body no room. */
    .wide.compact .inspector { --ms-space-4: 0.75rem; overflow: auto; }
    .compact .inspector > .now-bar { position: sticky; z-index: 1; inset-block: 0; margin: 0; border-radius: 0; }
    .compact .workflow { flex: 1 0 auto; }
    .compact .workflow-body { flex-basis: 5rem; }
    :is(.panel-top, .sheet-body, .workflow-body):focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -2px; }

    [data-notice-slot] { margin-block-start: var(--ms-space-3); }
    .narrow [data-notice-slot] { margin-block-end: var(--ms-space-2); }
    /* One placement: centred in the map canvas, --ms-toast-offset up. */
    .notice-toast {
      position: absolute;
      z-index: 10;
      inset-inline: 0;
      inset-block-end: var(--ms-toast-offset);
      inline-size: fit-content;
      max-inline-size: min(28rem, 100% - 2 * var(--ms-space-3));
      margin-inline: auto;
      box-shadow: var(--ms-shadow-2);
    }
    .notice-toast[hidden] { display: none; }

    .problem { display: grid; gap: var(--ms-space-3); justify-items: start; padding: var(--ms-space-4); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); }
    .problem p { margin: 0; font-weight: var(--ms-w-medium); }
    .loading { margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); }


    .now-pill {
      --ms-local: var(--ms-surface-card);
      position: absolute;
      z-index: 9;
      inset-inline-end: var(--ms-space-3);
      inset-block-end: max(var(--ms-space-3), var(--ms-safe-bottom));
      display: flex;
      gap: var(--ms-space-3);
      align-items: center;
      inline-size: fit-content;
      max-inline-size: calc(100% - 1.5rem);
      padding: var(--ms-space-3);
      background: var(--ms-local);
    }
    .now-pill .now-copy { flex: 0 1 auto; }
    .now-exit { flex: none; gap: var(--ms-space-1); }

    .sheet-scrim, .sheet-tools { display: none; }

    /* Programmatic focus after a workflow change is for assistive tech; a ring on a heading reads as a control. */
    h2[tabindex="-1"]:focus { outline: 0; }
    .narrow .app { --ms-app-bar-height: 3.35rem; }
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
      padding-block: 0 max(var(--ms-space-3), var(--ms-safe-bottom));
      padding-inline: max(var(--ms-space-3), var(--ms-safe-start)) max(var(--ms-space-3), var(--ms-safe-end));
      border-start-start-radius: var(--ms-radius-lg);
      border-start-end-radius: var(--ms-radius-lg);
      box-shadow: 0 -8px 26px rgb(0 0 0 / 14%);
      overflow: hidden;
      transition: block-size var(--ms-d2) var(--ms-ease-out);
      will-change: transform;
    }
    /* SheetController #detentHeights (sheet-controller.ts) mirrors these detents for drag snapping. */
    /* Half keeps its content's room and adds the tab bar's: a control and its 1px rule. */
    .narrow .mobile-sheet[data-detent="half"] { block-size: calc(min(56%, 30rem) + var(--ms-control) + 1px); }
    /* A full Home stack needs one spacing step of headroom above the tab bar. */
    .mobile-sheet[data-detent="half"][data-workflow="none"] { block-size: auto; max-block-size: calc(min(56%, 30.5rem) + var(--ms-control) + 1px + var(--ms-space-1)); }
    .narrow .mobile-sheet[data-detent="full"] { block-size: min(92%, calc(100% - 9rem)); }
    .narrow .mobile-sheet:is(.dragging, .instant) { transition: none; }
    .narrow .mobile-sheet[data-detent="peek"] .sheet-panel { display: none; }

    /* The grip never shrinks: a capped sheet would centre a two-row Now bar under the handle. */
    .narrow .sheet-grip {
      position: relative;
      flex: none;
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
    .sheet-grip .battery-ring + .now-copy { justify-content: space-between; }
    .narrow .sheet-handle {
      position: absolute;
      inset-block-start: var(--ms-space-1);
      inset-inline-start: 50%;
      inline-size: 3rem;
      block-size: 0.25rem;
      border-radius: var(--ms-radius-pill);
      background: var(--ms-line-strong);
      transform: translateX(-50%);
    }
    .narrow .sheet-panel { display: flex; flex: auto; flex-direction: column; min-block-size: 0; }
    /* On a short sheet the pinned heading and notice give the body at least half. */
    .narrow .sheet-body { flex: auto; min-block-size: 0; padding-block-end: var(--ms-space-1); overflow: auto; overscroll-behavior: contain; }
    .narrow .ms-select[slot="floor"] { max-inline-size: 8rem; }
    .narrow .robot-name { max-inline-size: min(8rem, 36%); }
    .narrow .now-pill { inset-inline-start: var(--ms-space-3); inline-size: auto; max-inline-size: none; }
    .narrow .now-pill .now-copy { flex: 1 1 auto; }
    .narrow .now-exit { min-inline-size: var(--ms-control); padding-inline: var(--ms-space-2); }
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
      .ms-tabbar > [aria-current="page"] .ms-icon { forced-color-adjust: none; color: HighlightText; background: Highlight; }
      .now-pill, .mobile-sheet, .problem, .notice { border: 1px solid CanvasText; }
      .sheet-handle { background: CanvasText; }
    }

    @media (prefers-reduced-motion: reduce) {
      .narrow .mobile-sheet { transition: none; }
    }
    /* Compact sheet, height < 480: a 48 px bar, peek
       and full, and the action bar in the grip row with its reason under it. */
    .compact .app { --ms-app-bar-height: 3rem; }
    .compact .mobile-sheet[data-detent="full"] { block-size: 72%; }
    .compact .sheet-grip { flex-wrap: wrap; row-gap: 0; }
    /* On a short, narrow phone 20rem leaves the actions no room beside the
       status, so it takes its own row above them. */
    .compact .sheet-grip > .now-bar { flex-basis: 20rem; padding: 0; background: none; }
    /* The Now bar's status and detail share one line when they fit, so peek keeps the map. */
    .sheet-grip .battery-ring + .now-copy, .compact .now-copy { display: flex; flex-wrap: wrap; column-gap: var(--ms-space-2); align-items: baseline; }
    .compact .now-title { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
  `];
