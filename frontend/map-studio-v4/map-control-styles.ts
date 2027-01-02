import { css, html } from "lit";
import { switchStyles } from "./switch-styles";

// Anchor the open palette to the rail, even when Follow appears.
const layout = css`
  .map-tools:has([data-map-panel]) {
    inset-inline: 0;
    justify-content: flex-end;
    pointer-events: none;
  }
  .map-tools:has([data-map-panel]) > * { pointer-events: auto; }
  .map-rail:has(> .ms-chip) .map-control-panel { --extra-row: var(--row); }
  .map-control-panel {
    position: absolute;
    inset-block-start: calc(100% + var(--ms-space-2));
    inset-inline-end: 0;
    z-index: 18;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    inline-size: min(100%, 21rem);
    max-block-size: calc(100cqh - var(--map-sheet-offset, 0px) - var(--extra-row, 0px) - var(--ms-control) - 2.25rem);
    padding: var(--ms-space-2) var(--ms-space-3);
    cursor: default;
    overflow: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    scroll-padding-block: var(--ms-space-2);
    overflow-wrap: anywhere;
    color: var(--ms-text);
    font: var(--ms-t-meta);
    box-shadow: var(--ms-shadow-3);
    border-radius: var(--ms-radius-lg);
  }
  .map-control-panel > * + * { border-block-start: 1px solid var(--ms-line); margin-block-start: var(--ms-space-2); }
  .map-control-panel :is(.control-heading, .camera-tools, .zoom-steps) {
    display: flex;
    align-items: center;
    gap: var(--ms-space-1);
    flex-wrap: wrap;
  }
  .map-control-panel h3 { margin: 0; font: var(--ms-t-head); }
  .control-heading > button { margin-inline-start: auto; }
  .map-control-panel .ms-btn, .map-control-panel .ms-row { color: var(--ms-text); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
  .map-control-panel .ms-btn { padding-inline: var(--ms-space-2); white-space: normal; }
  .map-control-panel :is(.ms-btn, .ms-row)[aria-disabled="true"] { color: var(--ms-text-quiet); border-color: transparent; }
  .map-control-panel .ms-btn--icon { padding: 0; }
  .view-presets, .overlay-options {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 2px;
    padding: 3px;
  }
  .view-presets .ms-btn, .overlay-options .ms-btn {
    flex-direction: column;
    min-inline-size: 0;
    padding: var(--ms-space-2) var(--ms-space-1);
    gap: var(--ms-space-1);
    border-radius: calc(var(--ms-radius-md) - 3px);
    line-height: 1.25;
  }
  .view-presets .ms-btn[aria-pressed="true"] {
    background: var(--ms-surface-card);
    color: var(--ms-text);
    box-shadow: var(--ms-shadow-1);
  }
  .view-icon { inline-size: 1.5rem; block-size: 1.5rem; flex: none; }
  .view-presets [aria-pressed="true"] .view-icon {
    color: var(--ms-resolved-indicator, var(--ms-accent));
    stroke-width: 2;
  }
  .view-hint { margin: var(--ms-space-2) 0 0; }
  .live-overlay {
    display: grid;
    gap: var(--ms-space-1);
    border-block-end: 1px solid var(--ms-line);
    padding-block-end: var(--ms-space-2);
    font-weight: var(--ms-w-medium);
  }
  .overlay-options { grid-template-columns: minmax(0, 1.3fr) minmax(0, 0.9fr) minmax(0, 1fr); }
  .overlay-options .ms-btn[aria-checked="true"] {
    border-color: var(--ms-resolved-indicator, var(--ms-accent));
    box-shadow: inset 0 -2px var(--ms-resolved-indicator, var(--ms-accent)), var(--ms-shadow-1);
  }
  @container (max-width: 19rem) {
    .overlay-options { grid-template-columns: minmax(0, 1fr); }
  }
  .camera-tools { margin-block-start: var(--ms-space-2); justify-content: space-between; }
  .step-pair { display: inline-flex; align-items: center; font: var(--ms-t-meta); }
  .camera-tools .zoom-steps { flex-wrap: nowrap; gap: 0; border-radius: var(--ms-radius-md); background: var(--ms-surface-sunken); }
  .zoom-steps output { min-inline-size: 5ch; text-align: center; }
  .layer-count { margin-inline-start: var(--ms-space-1); }
  .map-control-panel .ms-row {
    min-inline-size: 0;
    gap: var(--ms-space-2);
    padding-block: 0;
    padding-inline: var(--ms-space-2) var(--ms-space-1);
    box-shadow: none;
    border-radius: var(--ms-radius-sm);
  }
  .map-control-panel [data-layer-control] { min-block-size: max(var(--ms-control), 3rem); }
  .map-control-panel [data-layer-control] + [data-layer-control] { border-block-start: 1px solid var(--ms-line); border-radius: 0; }
  .map-control-panel [data-layer-control] small { margin-block-start: 2px; padding-block-end: var(--ms-space-1); }
  .map-control-panel .ms-row[aria-pressed="true"] { background: transparent; box-shadow: none; }
  .map-control-panel .ms-row > span:first-of-type { flex: 1; min-inline-size: 0; padding-block: var(--ms-space-1); }
  .map-control-panel small { display: block; font: var(--ms-t-meta); }
  .map-control-panel :is(small, .layer-count, .view-hint, .ms-row > .ms-icon) { color: var(--ms-text-quiet); }
  .map-control-panel .ms-row[aria-pressed="true"] > .ms-icon { color: var(--ms-resolved-indicator, var(--ms-accent)); }
  .map-control-panel .retry-layer { inline-size: 100%; margin-block: var(--ms-space-1); }
  @media (hover: hover) {
    .map-control-panel .ms-row:hover:not([aria-disabled="true"]) { background: var(--ms-surface-sunken); }
  }
  /* On a phone the saved date occupies the next grid row. Give the
     popover the toolbar as its anchor instead of the full-height rail. */
  @container (max-width: 36rem) {
    .map-rail:has(> .ms-chip) .map-tools:has([data-map-panel]) {
      position: absolute;
      grid-area: auto;
      inset-block-start: 0;
    }
    .map-rail:has(> .ms-chip) .map-control-panel { inset-block-start: calc(100% + var(--row)); }
  }
  /* Large text puts Ride along under Map options, where the panel opens. */
  @container (max-width: 20rem) { .map-tools:has([data-map-panel]) > button { display: none; } }
  @container (min-width: 650px) and (max-height: 490px) {
    .map-control-panel { grid-template-columns: repeat(2, minmax(0, 1fr)); inline-size: min(100%, 41rem); column-gap: var(--ms-space-4); align-items: start; }
    .map-control-panel > [role="group"] + [role="group"] { grid-column: 2; grid-row: 1 / span 2; margin: 0; border: 0; }
  }
  /* At high zoom, reserve one column for Close and use the full height
     above the robot status. The floor and date return with the map. */
  @container (max-height: 22rem) {
    .map-rail:has([data-map-panel]) > :is(.map-context, .ms-chip, .camera-slot),
    .map-tools:has([data-map-panel]) > button { display: none; }
    .map-rail:has(> .ms-chip) .map-tools:has([data-map-panel]) { inset-block-start: 0; }
    .map-rail .map-tools .map-control-panel {
      inset-block-start: -.375rem;
      inset-inline-end: calc(var(--ms-control) + var(--ms-space-2));
      max-inline-size: calc(100% - var(--ms-control) - var(--ms-space-2));
      max-block-size: calc(100cqh - var(--map-sheet-offset, 0px) - .75rem);
      padding: var(--ms-space-1) var(--ms-space-2);
    }
    .view-presets .ms-btn { padding-block: var(--ms-space-1); gap: 0; }
    .view-icon { inline-size: 1.25rem; block-size: 1.25rem; }
  }
  @media (forced-colors: active) {
    .view-presets .ms-btn[aria-pressed="true"] { border: 2px solid Highlight; background: Highlight; color: HighlightText; forced-color-adjust: none; }
    .view-presets [aria-pressed="true"] .view-icon { color: HighlightText; }
    .map-control-panel .ms-row[aria-pressed="true"] { forced-color-adjust: auto; color: ButtonText; }
  }
`;

export const panelStyles = html`<style>${switchStyles.cssText}${layout.cssText}</style>`;
