import { css, html, nothing, type TemplateResult } from "lit";
import type { NoButtonAction, PrimaryAction, WorkspaceState } from "./contracts";
import { deleteSubject } from "./state";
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

// Discard must still work if a workflow's own chunk never loaded.
const discardDialogCopy = (state: WorkspaceState, t: ShellTemplateHost["t"]): DialogPresentation => {
  const plan = state.workflow === "plan";
  const saved = deleteSubject(state, plan ? "confirmDeletePlan" : "confirmDeleteArea")?.name;
  return {
    title: t("v4_discard_title", "Discard changes?"),
    detail: saved === undefined
      ? plan
        ? t("v4_discard_new_plan_detail", "This new plan hasn't been saved, and discarding it can't be undone.")
        : t("v4_discard_new_area_detail", "This new area hasn't been saved, and discarding it can't be undone.")
      : plan
        ? t("v4_discard_plan_detail", "Your changes to \"{name}\" haven't been saved, and discarding them can't be undone.", { name: saved })
        : t("v4_discard_area_detail", "Your changes to \"{name}\" haven't been saved, and discarding them can't be undone.", { name: saved }),
    cancelLabel: t("v4_keep_area_editing", "Keep editing"),
    confirmLabel: t("v4_discard", "Discard"),
    action: "discard",
  };
};

export const prepareDialog = (host: ShellTemplateHost, state: WorkspaceState, primary: PrimaryAction | NoButtonAction) => {
  if (!state.dialog) return undefined;
  const discard = state.dialog === "discardDraft";
  const dialog = discard
    ? discardDialogCopy(state, host.t)
    : host.views(state).value?.dialogCopy(state.dialog, state, host.localize);
  if (!dialog) return undefined;
  const busy = discard && (state.command === "pending" || host.dialogSave !== null);
  const save = discard && (primary.id === "save-plan" || primary.id === "save-area") && (primary.enabled || busy) ? primary.id : null;
  return { dialog, busy, discard, save };
};

export const renderDialog = (
  host: ShellTemplateHost,
  { dialog, busy, discard, save }: NonNullable<ReturnType<typeof prepareDialog>>,
  live: TemplateResult,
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
