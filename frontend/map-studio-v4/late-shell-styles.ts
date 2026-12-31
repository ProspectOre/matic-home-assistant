import { css } from "lit";
import { messageStyles } from "./message-styles";

/**
 * Shell rules for what shows only once Home or a space has loaded: its
 * messages, the scrim behind a full sheet and the Full map pill's details. The
 * shell adopts them with the first of those modules, so startup doesn't carry them.
 */
export const lateShellStyles = css`
${messageStyles}
:where(.narrow) .sheet-scrim {
  position: absolute;
  z-index: 3;
  inset: 0;
  inset-block-end: var(--map-sheet-offset, 0px);
  display: block;
  border: 0;
  background: color-mix(in srgb, #000 18%, transparent);
  cursor: pointer;
}
:where(.narrow) .sheet-scrim:focus-visible { outline: 3px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -3px; }
.now-pill .now-copy { flex: 0 1 auto; }
.now-exit { flex: none; gap: var(--ms-space-1); }
.narrow .now-pill { inset-inline-start: var(--ms-space-3); inline-size: auto; max-inline-size: none; }
.narrow .now-pill .now-copy { flex: 1 1 auto; }
.narrow .now-exit { min-inline-size: var(--ms-control); padding-inline: var(--ms-space-2); }
/* Leave a single usable scroll area when text, the heading and a wrapped
   action bar would otherwise consume the entire panel. The tabs and active
   robot controls stay within reach. A drawing has its own tool scroller.
   Below 480px the landscape layout already owns scrolling. */
@container (min-height: 480px) and (max-height: 35rem) {
  .root .app { --ms-app-bar-height: clamp(48px, 2.5rem, 72px); }
  .app-bar { --ms-control: max(44px, 1.875rem); --ms-space-3: min(.75rem, 12px); }
  .app-bar .title { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
  .inspector .panel-heading h2 { font: var(--ms-t-head); }
  .narrow .sheet-grip .sheet-handle { inset-block-start: 5px; block-size: 4px; }
  .root .workspace:not(.comparison) > .inspector:not([data-workflow="draw"]) {
    --ms-space-3: min(12px, .75rem);
    --ms-space-4: min(16px, 1rem);
    overflow: auto;
    overscroll-behavior: contain;
    scroll-padding-block: var(--status-height, 4px) var(--nav-height, 4px);
  }
  .root .workspace:not(.comparison) .inspector:not([data-workflow="draw"]) :is(.workflow, .workflow-body, .sheet-panel, .sheet-body, .panel-top) {
    flex: none;
    max-block-size: none;
    overflow: visible;
  }
  .inspector .battery-ring { display: none; }
  .inspector .now-bar { padding: var(--ms-space-1) var(--ms-space-2); }
  .inspector .now-copy { display: flex; flex-wrap: wrap; column-gap: var(--ms-space-1); align-items: baseline; }
  .inspector .now-title { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
  .narrow .inspector.mobile-sheet { padding-block-end: var(--ms-safe-bottom); }
  .mobile-sheet:has(.ms-tabbar) { --nav-height: calc(var(--tabs-height, max(48px, 2.35rem)) + var(--ms-safe-bottom)); }
  .narrow .ms-tabbar {
    position: sticky;
    inset-block-end: 0;
    z-index: 2;
    margin: auto calc(-1 * var(--ms-space-3)) 0;
    padding-inline: var(--ms-space-3);
  }
  .ms-tabbar .ms-btn { min-block-size: max(44px, 2rem); }
  .ms-tabbar .ms-icon { block-size: 1rem; }
  .wide .space-tabs { margin-block-start: var(--ms-space-1); }
  .wide .space-tabs .ms-btn { min-block-size: max(44px, 2rem); }
  .inspector:has(.now-actions) { --status-height: var(--actions-height, max(56px, 2.75rem)); }
  .inspector .sheet-grip:has(.now-actions), .inspector .now-bar:has(.now-actions) { display: contents; --ms-local: inherit; }
  .inspector .now-bar > .now-actions {
    position: sticky;
    inset-block-start: 0;
    z-index: 3;
    order: -1;
    flex: none;
    gap: var(--ms-space-1);
    padding-block: var(--ms-space-1);
    background: var(--ms-local);
  }
  .inspector .now-actions .ms-btn {
    flex: 1 1 auto;
    white-space: normal;
    min-block-size: max(44px, 2rem);
    padding-inline: var(--ms-space-1);
  }
  /* With no box on the bar, keep the Last clean tap inside the status text. */
  .inspector .now-bar:has(.now-actions) > .now-copy { position: relative; flex: none; padding-block-end: var(--ms-space-1); }
  .wide .inspector:has(.now-actions) :is(.now-copy, .now-actions) { padding-inline: var(--ms-space-4); }
  .narrow .sheet-grip:has(.now-actions) .sheet-handle {
    position: relative;
    inset: auto;
    align-self: center;
    flex: none;
    order: -2;
    /* The grip has no box either. Let the whole padded handle start a drag. */
    box-sizing: content-box;
    padding-block: 14px;
    background-clip: content-box;
    transform: none;
    touch-action: none;
  }
}
/* At 400% zoom the heading and Back would shrink to a sliver, so the panel scrolls whole and reaches the sheet's edges. */
@media (max-height: 320px) {
  .narrow .mobile-sheet[data-detent="full"] { padding-block-end: var(--ms-safe-bottom); }
  .narrow [data-detent="full"] .sheet-panel { margin-inline: calc(-1 * var(--ms-space-3)); padding-inline: var(--ms-space-3); overflow: auto; }
  .narrow [data-detent="full"] .sheet-panel > :is(.panel-top, .sheet-body) { flex: none; max-block-size: none; overflow: visible; }
}
`;
