import { LitElement, css, html } from "lit";
import { controls } from "./controls";
import { formControls } from "./form-controls";
import { listStyles } from "./list-styles";
import { base, tokens } from "./tokens";
import type { MaticBackend } from "./backend";
import type { DateFormat, Localize, ResourceState, Workflow, WorkspaceIntent, WorkspaceState } from "./contracts";
import { WORKSPACE_INTENT_EVENT } from "./map-canvas";
import { heldReasonKey, initialWorkspaceState } from "./state";
import { translate } from "./localize";

type ResourceWorkflow = Extract<Workflow, "rooms" | "plans" | "plan" | "areas" | "draw" | "areaReview" | "history">;

/**
 * What a space's element shares: the props the shell sets on whichever one
 * is open (shell.ts #workflowBody), its rules, and the loading, failed and
 * empty lines of the saved resources it shows. Each space subclasses it in
 * its own lazy chunk.
 */
export class SpaceView extends LitElement {
  static override properties = {
    state: { attribute: false },
    backend: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    narrow: { type: Boolean },
  };

  static override styles = [tokens, base, controls, formControls, listStyles, css`
:host { display: block; min-inline-size: 0; container-type: inline-size; }
.ms-row--danger { color: var(--ms-resolved-danger-text, var(--ms-danger)); }
button, select, input[type="checkbox"] { cursor: pointer; }
.settings-group { border: 1px solid var(--ms-line); }
.settings-group > div > button.ms-row { --ms-local: inherit; padding-inline: var(--ms-space-4); border-radius: inherit; }
.stack { display: grid; gap: var(--ms-space-3); }
.loading, .empty, .problem, .notice {
--ms-local: var(--ms-surface-sunken);
padding: var(--ms-space-3);
border-radius: var(--ms-radius-md);
background: var(--ms-local);
font: var(--ms-t-meta);
}
/* As the shell's notices: the text keeps the primary colour on the tone tint. */
.problem, .notice[data-tone="warning"] { --ms-local: color-mix(in srgb, var(--notice-tone) 12%, var(--ms-surface-card)); color: var(--ms-text); }
.problem { --notice-tone: var(--ms-danger); }
.notice[data-tone="warning"] { --notice-tone: var(--ms-warning); }
.list { display: grid; gap: var(--ms-space-2); }
.group { display: grid; gap: var(--ms-space-2); }
.floor[aria-current="true"] { border-color: var(--ms-resolved-indicator, var(--ms-accent)); background: color-mix(in srgb, var(--ms-accent) 12%, var(--ms-local)); }
.problem p { margin: 0; }
@media (forced-colors: active) { .problem, .notice { border: 1px solid CanvasText; } .floor[aria-current="true"] { forced-color-adjust: none; color: HighlightText; background: Highlight; border-color: Highlight; } }
.toolbar { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.floor small, .snapshot small, .list-button small { margin-inline-start: auto; color: color-mix(in srgb, var(--ms-text) 78%, var(--ms-local)); font-weight: var(--ms-w-regular); }
.timeline { display: grid; gap: var(--ms-space-2); }
.timeline-ends { display: flex; justify-content: space-between; margin: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.lines { display: grid; gap: 0.125rem; color: var(--ms-text); font: var(--ms-t-meta); }
.line { display: flex; gap: var(--ms-space-1); align-items: flex-start; }
.line .ms-icon { flex: none; inline-size: 1rem; block-size: 1rem; color: var(--ms-warning); }
`];

  state: WorkspaceState = initialWorkspaceState();
  backend: MaticBackend | null = null;
  localize?: Localize;
  // The phone sheet holds the brush settings itself, above the tool row.
  narrow = false;
  dates?: DateFormat;
  /** The shell's Try again (shell.ts #retry), for the chunks a space loads itself. */
  retry!: (event: Event) => void;

  protected t(key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string {
    return translate(this.localize, key, fallback, placeholders);
  }

  protected readonly tr = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string =>
    this.t(key, fallback, placeholders);

  // Why the rows wait while a command runs, in the host's words.
  protected heldReason(): string | null {
    const held = heldReasonKey(this.state);
    return held ? this.t(held.reasonKey, held.reason) : null;
  }

  protected readonly emit = (intent: WorkspaceIntent): void => {
    this.dispatchEvent(new CustomEvent(WORKSPACE_INTENT_EVENT, {
      detail: intent,
      bubbles: true,
      composed: true,
    }));
  };

  protected resourceCopy(workflow: ResourceWorkflow): { readonly loading: string; readonly unavailable: string; readonly empty: string } {
    switch (workflow) {
      case "rooms":
      case "plans":
      case "plan":
        return {
          loading: this.t("v4_loading_rooms_plans", "Loading rooms and plans…"),
          unavailable: this.t("v4_rooms_plans_unavailable", "Home Assistant couldn't load rooms and plans."),
          empty: this.t("v4_no_rooms_plans", "This floor has no rooms yet. Name rooms in the Matic app to see them here."),
        };
      case "areas":
      case "draw":
      case "areaReview":
        return {
          loading: this.t("v4_loading_areas", "Loading saved areas…"),
          unavailable: this.t("v4_areas_unavailable", "Home Assistant couldn't load your saved areas."),
          empty: "",
        };
      case "history":
        return {
          loading: this.t("v4_loading_history", "Loading map history…"),
          unavailable: this.t("v4_history_unavailable", "Map history is unavailable right now."),
          empty: this.t("v4_no_map_history", "No saved map snapshots yet."),
        };
    }
  }

  // A reload keeps showing what is already loaded; only an empty load waits.
  protected resource(resource: ResourceState<unknown>, body: unknown, workflow: Exclude<ResourceWorkflow, "areas">) {
    const { status, value, problem } = resource;
    const copy = this.resourceCopy(workflow);
    if (value === null && (status === "idle" || status === "loading")) return html`<div class="loading" role="status">${copy.loading}</div>`;
    if (status === "error") {
      return html`
        <div class="stack">
          <div class="problem" role="alert">${copy.unavailable}</div>
          <div class="toolbar">
            <button class="ms-btn ms-btn--secondary" type="button" @click=${(event: Event) => {
              if (problem === "plan-module-unavailable" || problem === "history-module-unavailable") this.retry(event);
              else this.emit({ type: "open-workflow", workflow });
            }}>${this.t("v4_retry", "Try again")}</button>
          </div>
        </div>
      `;
    }
    if (status === "empty") return html`<div class="empty">${copy.empty}</div>`;
    return body;
  }
}
