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
`;
