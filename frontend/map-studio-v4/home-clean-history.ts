import { html, LitElement, nothing } from "lit";
import type { DateFormat, NoticePlaceholders, ScheduledRun, WorkspaceState } from "./contracts";
import { lastCleanLine, lastFinishedRun, repeatableRun } from "./last-clean";
import type { RunRecord } from "./run-history-data";
import { WORKSPACE_ACTION_EVENT, WORKSPACE_INTENT_EVENT } from "./map-canvas";
import { homeRetry } from "./home-retry";
import { formatDateTime } from "./localize";

interface HomeExtrasModel {
  readonly runs: readonly RunRecord[];
  readonly dates: DateFormat | undefined;
  readonly t: (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
  readonly repeatDisabled: boolean;
  readonly schedule: ScheduledRun | null;
  readonly retryState?: WorkspaceState;
  readonly recheck: () => void;
  readonly openSchedule: () => void;
  readonly loadHistory: boolean;
  readonly pending: boolean;
}

export class HomeCleanHistory extends LitElement {
  static override properties = {
    model: { attribute: false },
  };

  model: HomeExtrasModel | undefined;

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  override render() {
    const model = this.model;
    if (!model) return nothing;
    const repeat = repeatableRun(model.runs);
    const last = lastFinishedRun(model.runs);
    if (!repeat && !last && !model.schedule && !model.retryState && !model.loadHistory && !model.pending) return nothing;
    const { t, dates } = model;
    const line = last ? lastCleanLine(last, (key, values) => t(key, key, values as NoticePlaceholders), dates) : "";
    return html`
      ${model.loadHistory ? html`<button class="ms-btn ms-btn--secondary" type="button"
        @click=${() => this.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
          detail: { id: "load-runs" }, bubbles: true, composed: true,
        }))}>${t("v4_load_last_clean", "Load cleaning history")}</button>` : nothing}
      ${model.retryState ? homeRetry(model.retryState, t, model.recheck) : nothing}
      ${repeat ? html`<button class="ms-btn ms-btn--secondary" type="button"
        aria-disabled=${model.repeatDisabled ? "true" : nothing}
        @click=${() => {
          if (!model.repeatDisabled) this.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
            detail: { id: "repeat-clean" }, bubbles: true, composed: true,
          }));
        }}>${t("v4_repeat_clean", "Repeat")}</button>` : nothing}
      ${last ? html`<button class="ms-row ms-row--card last-clean" type="button"
        aria-label=${t("v4_last_clean_accessible", "Last clean, {summary}", { summary: line })}
        @click=${() => this.dispatchEvent(new CustomEvent(WORKSPACE_INTENT_EVENT, {
          detail: { type: "open-run", runId: last.id }, bubbles: true, composed: true,
        }))}>
        <span><strong>${t("v4_last_clean", "Last clean")}</strong><small>${line}</small></span>
      </button>` : nothing}
      ${model.schedule ? html`<button class="ms-row ms-row--card home-schedule" type="button" data-launcher="runs"
        @click=${model.openSchedule}>
        <span class="ms-row__body"><strong>${t("v4_home_robot_schedule", "Robot schedule")}</strong>
          <small>${formatDateTime(model.schedule.startsAt, dates)} · ${model.schedule.name}</small></span>
      </button>` : nothing}
      ${model.pending ? html`<div class="home-actions" role="status"><p>${t("v4_shortcuts_loading_catalogs", "Loading your saved home choices…")}</p></div>` : nothing}
    `;
  }
}

if (!customElements.get("matic-home-clean-history")) {
  customElements.define("matic-home-clean-history", HomeCleanHistory);
}
