import { css, html, nothing, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import type { HassEntityLike, HassLike, WorkspaceState } from "./contracts";
import { icon, iconHome } from "./icons";
import { cleanBarStyles } from "./home-clean-history";
import { endedCleanLine, recordedCleanLine } from "./last-clean";
import { listStyles } from "./list-styles";
import { translate } from "./localize";
import { messageText } from "./message-text";
import { nowBar, selectNowActions, type NowAction, type NowActionId } from "./now-bar";
import { savedRowStyles } from "./saved-row-styles";
import { selectControls } from "./select-controls";
import { statusCopy } from "./shell-presentation";
import { pausedRunEnded } from "./state";

// A call Home Assistant has not answered stops holding the controls after
// this long, as the administrator view's mutation acknowledgement does.
const CALL_WAIT_MS = 20_000;

type Call = readonly [domain: string, service: string, data: Readonly<Record<string, unknown>>];

type Kind = "start" | "motion" | "stop";

type Refusal = "limited" | "busy" | "held" | "problem";

/** The refusals of a start or a trip home that have words of their own. */
const REFUSALS: Readonly<Record<string, Refusal>> = {
  daily_room_limit_reached: "limited", coverage_native_session_active: "busy",
  dock_held_by_alert: "held", dock_held_by_problem: "problem",
};

/** The call in flight for one robot. A Stop replaces any other, and nothing replaces a Stop. */
interface Sent {
  readonly kind: Kind; readonly token: number;
  /** Home Assistant accepted a start or Stop the robot has not reported yet. */
  readonly answered: boolean;
  /** A Stop pressed while the robot was already finishing its room. */
  readonly finishing: boolean;
}

/** Whether an accepted Stop has yet to show: the robot still cleans or is paused, and isn't finishing its room either. */
const stopUnreported = (state: WorkspaceState, { kind, finishing }: Sent): boolean => kind === "stop"
  && (state.activity === "cleaning" || (state.activity === "paused" && !pausedRunEnded(state))) && (finishing || !state.smartStop);

const matic = (entity: HassEntityLike | undefined, entryId: string | null): boolean =>
  !!entryId && entity?.attributes?.matic_entry_id === entryId;

/** Whether a saved plan or a clean from here is under way, as the history sensor and `plan_running` report it. */
export const underway = (state: WorkspaceState, hass: HassLike | undefined): boolean =>
  state.lastRun?.outcome === "running"
  || Object.entries(hass?.states ?? {}).some(([id, entity]) =>
    id.startsWith("sensor.") && matic(entity, state.selection.entryId) && entity.attributes?.plan_running === true);

/**
 * The state the administrator view's Now bar reads, so Pause, Resume and Stop
 * follow the same rules for this user: a call in flight is a command
 * "starting", which keeps Stop in place before the robot reports the work and
 * holds Pause and Resume. The administrator view's own fences (`command`,
 * `unconfirmedStart`) belong to its sends and are ignored.
 * A saved plan that runs while the robot sits docked between legs shows in
 * the history sensor's run or, for a plan of custom areas only, which has no
 * rooms to count, in its `plan_running`; it counts as a start under way.
 * While the robot reports cleaning or paused, that is the run itself, so
 * Pause or Resume stays on offer.
 */
const nowState = (state: WorkspaceState, hass: HassLike | undefined, sent = false): WorkspaceState => ({
  ...state,
  pageActive: true,
  dataMode: "live",
  unconfirmedStart: false,
  host: { ...state.host, administrator: true },
  command: sent || (state.activity !== "cleaning" && state.activity !== "paused" && underway(state, hass)) ? "starting" : "idle",
});

/** Whether the robot has work this user can stop. */
export const householdWork = (state: WorkspaceState, hass: HassLike | undefined): boolean =>
  selectNowActions(nowState(state, hass)).some(({ id }) => id === "stop" || id === "stop-now");

/** What one render needs: the robot's status and buttons, and whether a clean can start. */
export interface HouseholdControlsView {
  readonly vacuum: string | undefined;
  /** Whether the robot is free to start a clean. */
  readonly ready: boolean;
  /** Why a clean can't start, or empty when it can or the status already says. */
  readonly reason: string;
  readonly now: TemplateResult;
  readonly notice: TemplateResult | typeof nothing;
  readonly cleanEverything: TemplateResult;
  readonly planRows: (plans: readonly HouseholdPlan[]) => TemplateResult;
}

/** A plan button's stable ID and display name. */
export interface HouseholdPlan {
  readonly id: string;
  readonly name: string;
}

/** The enabled plans the plan buttons name, for one robot or every robot. */
export const savedPlanChoices = (hass: HassLike | undefined, device?: string): readonly HouseholdPlan[] =>
  Object.entries(hass?.entities ?? {}).flatMap(([id, entry]) => {
    const { plan_id: planId, plan_name: name, plan_enabled: enabled } = hass?.states?.[id]?.attributes ?? {};
    return id.startsWith("button.") && (!device || entry.device_id === device) && entry.platform === "matic_robot"
      && entry.translation_key === "run_plan" && enabled === true
      && typeof planId === "string" && planId && typeof name === "string" && name ? [{ id: planId, name }] : [];
  });

export const savedPlans = (hass: HassLike | undefined): readonly string[] => savedPlanChoices(hass).map(({ name }) => name);

/**
 * The controls for everyone in the home, which the household view and the
 * dashboard card show: the robot's status, Stop, Pause and Resume, Clean
 * everything and the saved plans. They read only Home Assistant states this
 * user already receives and act only through Home Assistant actions, so Home
 * Assistant's own permissions decide what goes through.
 */
export class HouseholdControls implements ReactiveController {
  readonly #host: ReactiveControllerHost;
  readonly #hass: () => HassLike | undefined;
  readonly #state: () => WorkspaceState | undefined;
  readonly #sent = new Map<string, Sent>();
  /** Starts that may have reached the robot but have yet to be reported. */
  readonly #uncertainStarts = new Map<string, number>();
  readonly #notices = new Map<string, Kind | Refusal>();
  /** Starts let go of before their answer: the clean the robot shows may not be theirs, so a refusal still counts. */
  readonly #unanswered = new Map<string, number>();
  /** Each robot's wait for Home Assistant's answer. */
  readonly #waits = new Map<string, ReturnType<typeof setTimeout>>();
  #token = 0;

  constructor(host: ReactiveControllerHost, hass: () => HassLike | undefined, state: () => WorkspaceState | undefined) {
    this.#host = host;
    this.#hass = hass;
    this.#state = state;
    host.addController(this);
  }

  hostUpdate(): void {
    // An accepted start settles once the robot reports the work. One that is
    // unanswered settles once the robot itself cleans or is paused, because a
    // start paused before its answer gets none until the clean goes on. An
    // accepted Stop settles once the robot no longer shows the clean.
    const state = this.#state();
    const entryId = state?.selection.entryId;
    if (!state || !entryId) return;
    const sent = this.#sent.get(entryId);
    const reported = this.#reported(entryId);
    if (reported) this.#uncertainStarts.delete(entryId);
    if (sent?.answered) {
      if (sent.kind === "stop" ? !stopUnreported(state, sent) : reported) this.#settled(entryId);
    } else if (reported && sent?.kind === "start" && (state.activity === "cleaning" || state.activity === "paused")) {
      this.#settled(entryId);
      this.#unanswered.set(entryId, sent.token);
    }
  }

  hostDisconnected(): void {
    for (const wait of this.#waits.values()) clearTimeout(wait);
    this.#waits.clear();
    this.#sent.clear();
    this.#uncertainStarts.clear();
    this.#unanswered.clear();
    // The buttons drawn as held are free again.
    this.#host.requestUpdate();
  }

  readonly #t = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string =>
    translate(this.#hass()?.localize, key, fallback, placeholders);

  #settled(entryId: string): void {
    clearTimeout(this.#waits.get(entryId));
    this.#waits.delete(entryId);
    this.#sent.delete(entryId);
  }

  /** Whether the robot shown is `entryId`'s and reports work. */
  #reported(entryId: string): boolean {
    const state = this.#state();
    return state?.selection.entryId === entryId && householdWork(state, this.#hass());
  }

  /** The selected robot's vacuum entity. */
  vacuum(entryId: string | null): string | undefined {
    return this.#entity("vacuum.", (entity) => matic(entity, entryId))?.[0];
  }

  /** The live map goes to whoever may see the robot's Map camera, so without that camera there is none to ask for. */
  mapOffered(entryId: string | null): boolean {
    const camera = this.#entity("camera.", (entity) => matic(entity, entryId) && entity.attributes?.source === "local_room_map")?.[1];
    return !!camera && camera.state !== "unavailable";
  }

  #entity(prefix: string, test: (entity: HassEntityLike) => boolean): [string, HassEntityLike] | undefined {
    return Object.entries(this.#hass()?.states ?? {}).find(([id, entity]) => id.startsWith(prefix) && test(entity));
  }

  /** The enabled saved plans, as the robot's plan buttons name them. */
  plans(vacuum: string): readonly HouseholdPlan[] {
    const device = this.#hass()?.entities?.[vacuum]?.device_id;
    return device ? savedPlanChoices(this.#hass(), device) : [];
  }

  /** This robot's call in flight, if any. */
  #sentFor(entryId: string | null): Sent | undefined {
    return entryId ? this.#sent.get(entryId) : undefined;
  }

  /**
   * Send one call for `entryId`'s robot. Each robot has its own call in
   * flight, wait and notice. A Stop replaces a start, Pause or Resume in
   * flight; only the newest call's result is shown, on the robot it was sent to. An accepted start holds new
   * starts until that robot reports it. A call still unanswered after
   * CALL_WAIT_MS stops holding the controls and says it is unconfirmed.
   */
  #call(entryId: string, vacuum: string, [domain, service, data]: Call, kind: Kind): void {
    const hass = this.#hass();
    const current = this.#sentFor(entryId);
    if ((current && (kind !== "stop" || current.kind === "stop")) || typeof hass?.callService !== "function") return;
    const token = ++this.#token;
    clearTimeout(this.#waits.get(entryId));
    this.#sent.set(entryId, { kind, token, answered: false, finishing: !!this.#state()?.smartStop });
    if (kind === "start") this.#uncertainStarts.set(entryId, token);
    this.#notices.delete(entryId);
    this.#unanswered.delete(entryId);
    this.#host.requestUpdate();
    const settle = (failed: boolean, error?: unknown, timedOut = false) => {
      const sent = this.#sent.get(entryId);
      // A late refusal still resolves this start, even after its wait expired.
      // A newer start for the same robot must retain its own uncertainty.
      if (kind === "start" && failed && !timedOut && this.#uncertainStarts.get(entryId) === token) {
        this.#uncertainStarts.delete(entryId);
        this.#host.requestUpdate();
      }
      const reason = (error as { translation_key?: string } | undefined)?.translation_key;
      const notice = REFUSALS[reason ?? ""] ?? kind;
      if (this.#unanswered.get(entryId) === token) {
        this.#unanswered.delete(entryId);
        // Without a reason only the answer was lost, and the robot has shown that it cleans.
        if (failed && reason && reason !== "coverage_start_unconfirmed") this.#notices.set(entryId, notice);
        this.#host.requestUpdate();
      }
      if (sent?.token !== token) return;
      this.#host.requestUpdate();
      // Accepted, but not reported yet: the start stays held until the robot reports it or the wait ends.
      // An accepted Stop holds the controls too, as Home Assistant can show the clean for seconds longer.
      const state = this.#state();
      if (!failed && !sent.answered && (kind === "start" ? !this.#reported(entryId)
        : state?.selection.entryId === entryId && stopUnreported(state, sent))) {
        this.#sent.set(entryId, { ...sent, answered: true });
        return;
      }
      this.#settled(entryId);
      if ((kind === "start" && failed && !timedOut) || (kind === "stop" && !failed)
        || this.#reported(entryId)) this.#uncertainStarts.delete(entryId);
      // Nothing is known of an accepted Stop once another robot is shown.
      const unseen = kind === "stop" && sent.answered && state?.selection.entryId !== entryId;
      if (failed && (!sent.answered || timedOut) && !unseen) this.#notices.set(entryId, notice);
    };
    this.#waits.set(entryId, setTimeout(() => settle(true, undefined, true), CALL_WAIT_MS));
    void hass.callService(domain, service, data, { entity_id: vacuum }).then(() => settle(false), (error: unknown) => settle(true, error));
  }

  /** The Now bar's actions. While a Stop is in flight only Stop stays, held in place. */
  #actions(state: WorkspaceState): readonly NowAction[] {
    const sent = this.#sentFor(state.selection.entryId);
    const uncertain = !!state.selection.entryId && this.#uncertainStarts.has(state.selection.entryId);
    const actions = selectNowActions(nowState(state, this.#hass(), !!sent || uncertain));
    return sent?.kind === "stop"
      ? actions.filter(({ id }) => id === "stop" || id === "stop-now").map((action) => ({ ...action, enabled: false })) : actions;
  }

  #nowCall(id: NowActionId, state: WorkspaceState): Call {
    if (id === "dock") return ["vacuum", "return_to_base", {}];
    if (id === "pause") return ["vacuum", "pause", {}];
    if (id === "resume") return ["vacuum", "send_command", { command: "resume" }];
    if (id === "stop-now" && state.smartStop) return ["matic_robot", "stop_intelligent_cleaning", { stop_now: true, expected_run_id: state.smartStop.runId }];
    return ["matic_robot", "stop_intelligent_cleaning", { include_unmanaged: true }];
  }

  view(state: WorkspaceState): HouseholdControlsView {
    const t = this.#t;
    const hass = this.#hass();
    const entryId = state.selection.entryId;
    const vacuum = this.vacuum(entryId);
    // The status is the robot's, which this user reads from Home Assistant with or without a map.
    const run = state.lastRun;
    const ended = run && run.outcome !== "running" && (state.activity === "idle" || state.activity === "docked" || pausedRunEnded(state));
    const status = {
      ...statusCopy({
        ...state,
        command: this.#sentFor(entryId)?.kind === "stop" ? "settling" : state.command,
        coherence: "current",
        dataMode: "live",
        comparisonActive: false,
        // Between the parts of a plan the robot reports docked; the status says the run goes on.
      }, hass?.localize, undefined, underway(state, hass)),
      // The cleaning history is an administrator's, so this names only a clean from here that ended badly.
      ...(ended ? { lastClean: html`<span class="last-clean ms-meta ms-num">${endedCleanLine(recordedCleanLine(run, t), false, t)}</span>` } : {}),
    };
    const now = nowBar({
      status,
      actions: vacuum ? this.#actions(state) : [],
      localize: hass?.localize,
      onAction: (id) => {
        if (vacuum && entryId) this.#call(entryId, vacuum, this.#nowCall(id, state), id === "stop" || id === "stop-now" ? "stop" : "motion");
      },
    });
    const unanswered = entryId ? this.#notices.get(entryId) : undefined;
    const idle = state.activity === "idle" || state.activity === "docked";
    const ready = !!vacuum && state.host.connected && state.host.robotConnected && idle && !householdWork(state, hass);
    const reason = !vacuum || !state.host.connected || !state.host.robotConnected || ready ? ""
      : state.activity === "paused" ? t("v4_home_paused_detail", "Resume or stop this clean before starting a new one.")
        : t("v4_home_busy_detail", "You can start a new clean when it's done.");
    const held = !ready || !!this.#sentFor(entryId);
    const start = (call: Call) => () => { if (!held && vacuum && entryId) this.#call(entryId, vacuum, call, "start"); };
    const describedBy = held && reason ? "household-reason" : nothing;
    return {
      vacuum, ready, reason, now,
      notice: unanswered === "limited" ? html`<p class="notice" data-tone="info" role="status">${messageText(t("v4_plan_all_limited", "Daily limit reached · Resets at midnight"))}</p>`
        : unanswered === "busy" ? html`<p class="notice" data-tone="info" role="status">${messageText(t("v4_notice_coverage_robot_busy", "The robot is already cleaning, so wait for it to finish."))}</p>`
        : unanswered ? html`<p class="notice" data-tone="error" role="alert">${messageText(unanswered === "stop"
          ? t("v4_notice_stop_unconfirmed", "Stop wasn't confirmed. The robot may still be moving.")
          : unanswered === "held" ? t("v4_notice_dock_held", "The robot still holds its clean. Fix what it reports, press Resume in the Matic app, then send it home.")
          : unanswered === "problem" ? t("v4_notice_dock_problem", "The robot reports a problem, so it can't go home. Fix it, then try again.")
          : t("v4_command_unanswered", "The robot hasn't answered. Try again in a moment."))}</p>` : nothing,
      cleanEverything: html`<div class="clean-bar" role="group" aria-label=${t("v4_ways_to_clean", "Ways to clean")}>
        <button class="ms-btn ms-btn--primary" type="button" aria-disabled=${held ? "true" : nothing} aria-describedby=${describedBy}
          @click=${start(["matic_robot", "clean_room_sequence", { all_rooms: true, use_room_schedule: true }])}>${icon(iconHome)}<span>${t("v4_clean_everything", "Clean everything")}</span></button>
      </div>`,
      planRows: (plans) => html`<ul class="ms-group">${plans.map(({ id, name }) => html`<li class="saved-row">
        <span class="ms-row ms-row__body"><span class="ms-row__title"><bdi>${name}</bdi></span></span>
        <button class="ms-btn saved-row__run" type="button" aria-label=${t("v4_shortcut_run", "Run {name}", { name })}
          aria-disabled=${held ? "true" : nothing} aria-describedby=${describedBy}
          @click=${start(["matic_robot", "run_selected_plan", { plan: id }])}>${t("v4_run", "Run")}</button>
      </li>`)}</ul>`,
    };
  }
}

/** The styles those templates need beside the shell's and the controls'. */
export const householdControlStyles = [selectControls, listStyles, savedRowStyles, cleanBarStyles, css`
.notice { margin-block: 0 var(--ms-space-3); }
#household-reason { margin: 0 0 var(--ms-space-2); }
`];
