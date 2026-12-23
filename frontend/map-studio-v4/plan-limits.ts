import type { DailyLimitHeldRoom, DailyRoomLimit } from "./backend-contracts";
import { dailyLimitValue } from "./daily-limit-value";
import { css, html, nothing, type LitElement } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { dailyLimitControl, dailyLimitStyles } from "./daily-limit-control";
import { dailyLimitProgressCopy, dailyLimitStatusCopy } from "./daily-limit-copy";
import { icon, iconChevronDown } from "./icons";
import { formatNumber, type Translate } from "./plan-copy";
import { canEditCoordinates } from "./state";
import { iconDue } from "./workflow-icons";

export const planLimitStyles = [dailyLimitStyles, css`
  .limits summary.ms-row { --ms-local: inherit; background: transparent; border-radius: 0; font: var(--ms-t-body); cursor: pointer; list-style: none; }
  .ms-group > .limits > summary.ms-row { padding-inline: var(--ms-space-4); }
  .limits summary::-webkit-details-marker { display: none; }
  .limits[open] > summary .ms-row__trail svg { transform: rotate(180deg); }
  .limits .room-limit { padding: var(--ms-space-3); border: 0; }
  .sheet-group .limits > summary.ms-row { padding-inline: var(--ms-space-3); }
  .sheet-group .limits .room-limit { padding-block-start: 0; }
  .limits .limit-heading strong { display: none; }
  .limits .ms-row__body { overflow-wrap: anywhere; }
  .limits .limit-value { font: var(--ms-t-meta); color: var(--ms-text-quiet); }
  .limits > .limits { margin-inline-start: var(--ms-space-3); border-block-start: 1px solid var(--ms-line); }
`];

export class PlanLimits {
  #active: HTMLDetailsElement | null = null;
  #draft: string | null = null;
  #submitted: number | null = null;

  sync(state: WorkspaceState, previous: WorkspaceState) {
    const id = this.#active?.dataset.limitRoom;
    if (!id) return;
    if (state.owner?.userKey !== previous.owner?.userKey || state.selection.entryId !== previous.selection.entryId
      || state.workflow !== previous.workflow || state.planView !== previous.planView
      || (state.workflow === "plan" && state.planDraft.id !== previous.planDraft.id)
      || state.resources.plans.value?.floorToken !== previous.resources.plans.value?.floorToken) {
      this.#active!.open = false;
      this.#active = null;
      this.#submitted = this.#draft = null;
    } else if (this.#submitted !== null && state.resources.plans.status === "ready"
      && dailyLimitValue(state.resources.plans.value?.rooms.find(room => room.roomId === id)?.dailyLimit) === this.#submitted) {
      this.#edit(null);
    }
  }

  constructor(private host: LitElement, private send: (intent: WorkspaceIntent) => void) {}

  list(state: WorkspaceState, t: Translate) {
    const rooms = state.resources.plans.value?.rooms;
    if (!rooms?.length) return nothing;
    return html`<details class="limits" @toggle=${(event: Event) => {
      const list = event.currentTarget as HTMLDetailsElement;
      if (list.open) list.scrollIntoView({ block: "start" });
      else if (this.#active && list.contains(this.#active)) this.#active.open = false;
    }}>
      <summary class="ms-row">
        <span class="ms-row__lead">${icon(iconDue)}</span>
        <span class="ms-row__body"><span class="ms-row__title">${t("v4_daily_limits", "Daily clean limits")}</span></span>
        <span class="ms-row__trail">${icon(iconChevronDown)}</span>
      </summary>
      ${repeat(rooms, room => room.roomId, room => this.row(state, t, room.roomId))}
    </details>`;
  }

  row(state: WorkspaceState, t: Translate, id: string, {
    inline = false, held, latest, capped = false, unknown = false,
  }: { inline?: boolean; held?: DailyLimitHeldRoom; latest?: DailyRoomLimit | undefined; capped?: boolean; unknown?: boolean } = {}) {
    const room = state.resources.plans.value?.rooms.find(candidate => candidate.roomId === id);
    if (!room) return held ? html`<bdi>${held.name}</bdi>
      <span class="ms-meta">${dailyLimitStatusCopy(held, t, value => formatNumber(state.locale, value))}</span>` : nothing;
    const daily = held ?? latest ?? room.dailyLimit;
    // The list of cleans comes with the room list, so a newer or unconfirmed count leaves it out.
    const stale = latest && (latest.reason || latest.completedToday !== room.dailyLimit?.completedToday);
    const count = (value: number) => formatNumber(state.locale, value);
    const offline = !state.host.connected || !state.host.robotConnected;
    const value = unknown && held?.limit ? t("v4_daily_limit_per_day", "{count} per day", { count: count(held.limit) })
      : capped && held && !offline ? dailyLimitProgressCopy(held, t, count)
      : held && !offline ? dailyLimitStatusCopy(held, t, count)
      : offline && daily?.limit && !daily.reason ? t("v4_daily_limit_per_day", "{count} per day", { count: count(daily.limit) })
      : daily?.reason ? dailyLimitStatusCopy(daily, t, count)
      : daily?.limit ? dailyLimitProgressCopy(daily, t, count) : t("v4_daily_limit_unlimited", "No limit");
    const active = this.#active?.isConnected && this.#active.dataset.limitRoom === id;
    return html`<details class="limits" data-limit-room=${id} @toggle=${(event: Event) => {
      const row = event.currentTarget as HTMLDetailsElement;
      if (!row.open && this.#active !== row) return;
      if (this.#active && this.#active !== row) this.#active.open = false;
      this.#active = row.open ? row : null;
      this.#submitted = this.#draft = null;
      this.host.requestUpdate();
      if (row.open) void this.host.updateComplete.then(() => row.scrollIntoView({ block: "nearest" }));
    }} @keydown=${(event: KeyboardEvent) => {
      if (event.key !== "Escape" || !active) return;
      event.stopPropagation();
      event.preventDefault();
      if (this.#submitted !== null && state.command === "pending") return;
      if (this.#draft !== null) this.#edit(null);
      else { this.#active!.open = false; this.#active!.querySelector("summary")?.focus(); }
    }}>
      <summary class="ms-row">
        <span class="ms-row__body"><bdi>${inline ? t("v4_daily_limit_title", "Daily clean limit") : held?.name ?? room.name}</bdi></span>
        <span class="limit-value">${value}</span>
        <span class="ms-row__trail">${icon(iconChevronDown)}</span>
      </summary>
      ${active ? dailyLimitControl(t, state, room.name, daily,
        !canEditCoordinates(state) || state.command === "pending", inline || held ? "room-limit-scope" : nothing, this.#draft,
        draft => this.#edit(draft), limit => {
          this.#submitted = this.#draft === null ? null : limit;
          this.send({ type: "set-room-daily-limit", roomId: id, limit });
        },
        held ? t("v4_daily_limit_scope", "Applies to plans and one-time cleans.")
          : inline ? t("v4_daily_limit_plan_scope", "Saves immediately for all plans and one-time cleans.")
          : null, stale ? undefined : room.dailyLimit?.cleans, room.dailyLimitLocked) : nothing}
    </details>`;
  }

  #edit(value: string | null) {
    const focus = (this.#draft === null) !== (value === null);
    this.#submitted = null;
    this.#draft = value;
    this.host.requestUpdate();
    if (focus) void this.host.updateComplete.then(() => {
      const target = this.#active?.querySelector<HTMLElement>(value === null ? "[data-custom-limit]" : "input")
        ?? this.#active?.querySelector("summary");
      target?.focus();
      if (target instanceof HTMLInputElement) target.select();
    });
  }
}
