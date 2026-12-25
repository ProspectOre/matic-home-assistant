import { html, nothing, type TemplateResult } from "lit";
import type { DialogPresentation } from "./dialog-copy";
import type { NoticePlaceholders, WorkspaceState } from "./contracts";
import { deleteSubject } from "./state";
import { dialogStyles } from "./dialog-styles";

export { dialogStyles };

export interface DialogViewHost {
  readonly t: (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
  readonly cancel: () => void;
  readonly closed: () => void;
  readonly keepDraft: () => void;
  readonly dismiss: () => void;
  readonly saveStarted: (token: object) => void;
  readonly dispatchAction: (id: string, settled: (saved: boolean) => void) => void;
  readonly saveSettled: (token: object, saved: boolean) => void;
  readonly confirm: (dialog: DialogPresentation) => void;
}

export const draftConfirmation = (state: WorkspaceState, t: DialogViewHost["t"]): DialogPresentation => {
  const plan = state.workflow === "plan";
  const saved = deleteSubject(state, plan ? "confirmDeletePlan" : "confirmDeleteArea")?.name;
  return {
    title: t("v4_discard_title", "Unsaved changes"),
    detail: saved === undefined
      ? plan
        ? t("v4_discard_new_plan_detail", "Discarding removes this new plan.")
        : state.areaDraft.zone ? t("v4_discard_new_zone_detail", "Discarding removes this drawing. No zone is added.")
        : t("v4_discard_new_area_detail", "Discarding removes this new area.")
      : plan
        ? t("v4_discard_plan_detail", "Discarding leaves \"{name}\" unchanged.", { name: saved })
        : t("v4_discard_area_detail", "Discarding leaves \"{name}\" unchanged.", { name: saved }),
    cancelLabel: t("v4_keep_area_editing", "Keep editing"),
    confirmLabel: t("v4_discard", "Discard"),
    action: "discard",
  };
};

export const renderDialog = (
  host: DialogViewHost,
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
    @cancel=${(event: Event) => { event.preventDefault(); host.cancel(); }}
    @close=${host.closed}
  >
    <h2 id="dialog-title" class="ms-modal__title">${discard ? html`<bdi dir="auto">${dialog.title}</bdi>` : dialog.title}</h2>
    <div id="dialog-detail" class="ms-modal__body">
      <p>${dialog.detail}</p>
      ${dialog.consequence ? html`<p>${dialog.consequence}</p>` : nothing}
      ${busy ? html`<p id="dialog-saving" role="status">${host.t("v4_notice_saving", "Saving…")}</p>` : nothing}
    </div>
    ${live}
    <div class="ms-modal__actions" ?data-draft=${discard}>
      <button
        class="ms-btn ms-btn--secondary"
        type="button"
        autofocus
        aria-disabled=${busy ? "true" : nothing}
        aria-describedby=${busy ? "dialog-saving" : nothing}
        @click=${discard ? host.keepDraft : host.dismiss}
      >${dialog.cancelLabel}</button>
      ${save ? html`<button
        class="ms-btn ms-btn--primary"
        type="button"
        aria-disabled=${busy ? "true" : nothing}
        aria-describedby=${busy ? "dialog-saving" : nothing}
        @click=${() => {
          if (busy) return;
          const token = {};
          host.saveStarted(token);
          host.dispatchAction(save, (saved) => host.saveSettled(token, saved));
        }}
      >${host.t("v4_save", "Save")}</button>` : nothing}
      ${dialog.confirmLabel ? html`<button
        class=${discard ? "ms-btn ms-btn--danger" : "ms-btn ms-btn--primary ms-btn--danger"}
        type="button"
        aria-disabled=${busy ? "true" : nothing}
        aria-describedby=${busy ? "dialog-saving" : nothing}
        @click=${() => { if (!busy) host.confirm(dialog); }}
      >${dialog.confirmLabel}</button>` : nothing}
    </div>
  </dialog>
`;
