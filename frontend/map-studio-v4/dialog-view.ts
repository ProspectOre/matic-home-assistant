import { css, html, nothing, type TemplateResult } from "lit";
import type { DialogPresentation } from "./dialog-copy";
import type { ShellTemplateHost } from "./shell-template";

export const dialogStyles = css`
.ms-modal { --ms-local: var(--ms-surface-card); inline-size: 24rem; max-block-size: calc(100% - max(var(--ms-space-4), var(--ms-safe-top)) - max(var(--ms-space-4), var(--ms-safe-bottom))); inset: max(var(--ms-space-4), var(--ms-safe-top)) max(var(--ms-space-4), var(--ms-safe-right)) max(var(--ms-space-4), var(--ms-safe-bottom)) max(var(--ms-safe-left)); padding: var(--ms-space-5); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); color: var(--ms-text); background: var(--ms-local); box-shadow: var(--ms-shadow-3); transition: var(--ms-d2) var(--ms-ease-out); }
@starting-style { .ms-modal { opacity: 0; translate: 0 var(--ms-space-2); } }
.ms-modal::backdrop { background: var(--ms-scrim); }
.ms-modal__title { margin: 0; font: var(--ms-t-head); }
.ms-modal__body p { color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.ms-modal__actions { display: flex; justify-content: flex-end; gap: var(--ms-space-2); }
@media (forced-colors: active) { .ms-modal { border-color: ButtonBorder; } }
`;

export const renderDialog = (
  host: ShellTemplateHost,
  dialog: DialogPresentation,
  live: TemplateResult,
  busy: boolean,
  discard: boolean,
  save: string | null,
) => html`
  <dialog
    class="ms-modal"
    aria-labelledby="dialog-title"
    aria-describedby="dialog-detail"
    @cancel=${(event: Event) => { event.preventDefault(); host.cancelTopLayer(); }}
    @close=${host.dialogClosed}
  >
    <h2 id="dialog-title" class="ms-modal__title">${discard ? html`<bdi dir="auto">${dialog.title}</bdi>` : dialog.title}</h2>
    <div id="dialog-detail" class="ms-modal__body">
      <p>${dialog.detail}</p>
      ${dialog.consequence ? html`<p>${dialog.consequence}</p>` : nothing}
      ${busy ? html`<p id="dialog-saving" role="status">${host.t("v4_notice_saving", "Saving…")}</p>` : nothing}
    </div>
    ${live}
    <div class="ms-modal__actions">
      <button
        class=${discard ? "ms-btn" : "ms-btn ms-btn--secondary"}
        type="button"
        autofocus
        aria-disabled=${busy ? "true" : nothing}
        aria-describedby=${busy ? "dialog-saving" : nothing}
        @click=${discard ? host.keepDraft : host.dismissDialog}
      >${dialog.cancelLabel}</button>
      ${save ? html`<button
        class="ms-btn ms-btn--secondary"
        type="button"
        aria-disabled=${busy ? "true" : nothing}
        aria-describedby=${busy ? "dialog-saving" : nothing}
        @click=${() => {
          if (busy) return;
          const token = {};
          host.onDialogSave(token);
          host.requestUpdate();
          host.dispatchAction(save, (saved) => host.dialogSaveSettled(token, saved));
        }}
      >${host.t("v4_save", "Save")}</button>` : nothing}
      <button
        class="ms-btn ms-btn--primary ms-btn--danger"
        type="button"
        aria-disabled=${busy ? "true" : nothing}
        aria-describedby=${busy ? "dialog-saving" : nothing}
        @click=${() => { if (!busy) host.confirmDialog(dialog); }}
      >${dialog.confirmLabel}</button>
    </div>
  </dialog>
`;
