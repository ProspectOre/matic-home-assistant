import { css } from "lit";

/** Confirmation, room settings and photo viewer dialog styling, loaded with their owners. */
export const dialogStyles = css`
.ms-modal { --ms-local: var(--ms-surface-card); inline-size: 24rem; max-block-size: calc(100% - max(var(--ms-space-4), var(--ms-safe-top)) - max(var(--ms-space-4), var(--ms-safe-bottom))); inset: max(var(--ms-space-4), var(--ms-safe-top)) max(var(--ms-space-4), var(--ms-safe-right)) max(var(--ms-space-4), var(--ms-safe-bottom)) max(var(--ms-space-4), var(--ms-safe-left)); padding: var(--ms-space-5); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); color: var(--ms-text); background: var(--ms-local); box-shadow: var(--ms-shadow-3); transition: var(--ms-d2) var(--ms-ease-out); }
@starting-style { .ms-modal { opacity: 0; translate: 0 var(--ms-space-2); } }
.ms-modal::backdrop { background: var(--ms-scrim); }
.ms-modal__title, .ms-modal__body { overflow-wrap: anywhere; }
.ms-modal__title { margin: 0; font: var(--ms-t-head); }
.ms-modal__body p { color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.ms-modal__actions { display: flex; justify-content: flex-end; gap: var(--ms-space-2); }
.ms-modal__actions[data-draft] {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr));
}
.ms-modal__actions[data-draft] .ms-btn { white-space: normal; overflow-wrap: anywhere; }
.ms-modal__actions[data-draft] .ms-btn--danger:nth-child(3) { grid-column: 1 / -1; border-color: transparent; }
@media (forced-colors: active) { .ms-modal { border-color: ButtonBorder; } }
`;
