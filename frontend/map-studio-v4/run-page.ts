import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { mdiCheckCircleOutline, mdiPause, mdiPlay } from "@mdi/js";
import { coverageControl } from "./cleaning-coverage";
import type { DateFormat, Localize, WorkspaceIntent, WorkspaceState } from "./contracts";
import { controls } from "./controls";
import { icon, iconBack } from "./icons";
import { formatDateTime, translate } from "./localize";
import type { Translate } from "./plan-copy";
import { pointInPolygon } from "./renderer-math";
import { trailFrameKey } from "./renderer-overlays";
import { robotGlyph } from "./robot-glyph";
import type { RunRecord, RunTrail, TrailPoint } from "./run-history-data";
import { runStarterLabel } from "./run-starter";
import { runItemResult, runItems, runNextStep, runOutcome, runTitle, runWhen } from "./run-text";
import { initialWorkspaceState } from "./state";
import { base, tokens } from "./tokens";
import { trailColour, trailProgress } from "./trail-colours";
import { replayPose, trailUpTo } from "./trail-path";

const RUN_PAGE_TAG = "matic-run-page-v4";

/** Every trail recorded for a clean: the one on the map shown now can be missing from the list. */
export const runTrails = (run: RunRecord, currentFrame: string): RunRecord["trails"] =>
  !run.trail || run.trails.some(({ id }) => id === run.trail) ? run.trails
    : [...run.trails, { id: run.trail, mapSessionKey: currentFrame, startedAt: run.startedAt }];

/** Milliseconds from the first point to each; null when a time is missing or runs backward. */
const trailTimes = (points: readonly TrailPoint[]): readonly number[] | null => {
  const start = points[0]?.[2];
  if (start == null) return null;
  const times: number[] = [];
  for (const point of points) {
    const time = point[2] == null ? NaN : Math.round((point[2] - start) * 1000);
    if (!(time > (times.at(-1) ?? -1))) return null;
    times.push(time);
  }
  return times.at(-1)! >= 1000 ? times : null;
};

interface Recording {
  readonly trail: RunTrail;
  readonly points: readonly TrailPoint[];
  readonly times: readonly number[] | null;
  /** The slider's track in the map's trail colours, as gradient stops. */
  readonly colours: string;
}

const trackColours = (trail: RunTrail, points: readonly TrailPoint[], times: readonly number[] | null): string => {
  const progress = trailProgress(trail).flat();
  const last = points.length - 1;
  return Array.from({ length: 25 }, (_, step) => {
    const index = Math.max(0, Math.round(last * step / 24));
    const at = times ? times[index]! / times.at(-1)! : step / 24;
    return `rgb(${trailColour(progress[index] ?? 1).join(" ")}) ${(at * 100).toFixed(1)}%`;
  }).join();
};

const nearestTime = (times: readonly number[], value: number): number => {
  const after = times.findIndex((time) => time >= value);
  if (after < 0) return times.length - 1;
  return after && value - times[after - 1]! < times[after]! - value ? after - 1 : after;
};

/**
 * One clean from Activity: what happened, and its trail on the map with a
 * player. The map draws the trail up to the player's point, so the robot always
 * leads it. Nothing here starts a clean. Photos from the same time are slotted.
 */
export class MaticRunPageV4 extends LitElement {
  static override properties = {
    state: { attribute: false },
    run: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    emit: { attribute: false },
  };

  static override styles = [tokens, base, controls, css`
:host { display:grid; gap:var(--ms-space-3); min-inline-size:0; }
header { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:start; gap:.125rem var(--ms-space-2); scroll-margin-block-start:var(--ms-space-4); }
.back { padding:0; inline-size:var(--ms-control); margin-inline-start:calc((1.25rem - var(--ms-control)) / 2); }
h3 { margin:0; padding-block:calc((var(--ms-control) - 1.3em) / 2) 0; font:var(--ms-t-title); overflow-wrap:anywhere; }
h3:focus:not(:focus-visible) { outline:none; }
p { margin:0; }
header p { grid-column:2; }
.result { font-weight:var(--ms-w-medium); }
.guidance { color:var(--ms-text-quiet); font:var(--ms-t-meta); }
.card { display:grid; gap:var(--ms-space-2); min-inline-size:0; padding:var(--ms-space-3) var(--ms-space-4); border-radius:var(--ms-radius-md); background:var(--ms-surface-card); }
.card .ms-btn { white-space:normal; overflow-wrap:anywhere; }
.choices { display:flex; flex-wrap:wrap; gap:var(--ms-space-2); }
.player { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; column-gap:var(--ms-space-3); }
.play { padding:0; inline-size:var(--ms-control); block-size:var(--ms-control); border:0; border-radius:50%; background:var(--ms-accent); color:var(--ms-on-accent); }
:is(.play, .player input):disabled { opacity:.5; }
.player input { inline-size:100%; min-block-size:var(--ms-control); margin:0; accent-color:var(--ms-accent); }
/* The track is the trail's own timeline: a colour on the map is the same moment here. */
@media not (forced-colors: active) {
  .player input { --track:linear-gradient(to right, var(--trail-colours)); appearance:none; background:none; }
  .player input:dir(rtl) { --track:linear-gradient(to left, var(--trail-colours)); }
  .player input::-webkit-slider-runnable-track { block-size:.5rem; border-radius:1rem; background:var(--track); box-shadow:0 0 0 1px rgb(17 24 39 / .6); }
  .player input::-moz-range-track { block-size:.5rem; border-radius:1rem; background:var(--track); box-shadow:0 0 0 1px rgb(17 24 39 / .6); }
  .player input::-webkit-slider-thumb { appearance:none; box-sizing:border-box; inline-size:1.5rem; block-size:1.5rem; margin-block-start:-.5rem; border:3px solid #fff; border-radius:50%; background:var(--ms-accent); box-shadow:0 0 0 1px rgb(17 24 39 / .6); }
  .player input::-moz-range-thumb { box-sizing:border-box; inline-size:1.5rem; block-size:1.5rem; border:3px solid #fff; border-radius:50%; background:var(--ms-accent); box-shadow:0 0 0 1px rgb(17 24 39 / .6); }
}
.player output { grid-column:2; overflow-wrap:anywhere; }
.preview { display:block; inline-size:100%; block-size:clamp(9rem, 21dvh, 17rem); border-radius:var(--ms-radius-sm); background:var(--ms-surface-sunken); }
.preview path { fill:none; stroke:var(--ms-accent); stroke-width:3; stroke-linecap:round; stroke-linejoin:round; vector-effect:non-scaling-stroke; }
.preview .rest { stroke:var(--ms-text); opacity:.28; }
.preview circle { fill:var(--ms-accent); stroke:var(--ms-surface-card); stroke-width:2.5; vector-effect:non-scaling-stroke; }
dl { display:grid; gap:.625rem; margin:0; }
dl div { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:.5rem; }
dt { overflow-wrap:anywhere; }
dd { display:flex; align-items:center; gap:.3rem; margin:0; font:var(--ms-t-meta); color:var(--ms-text-quiet); }
dd[data-attention] { color:var(--ms-text); font-weight:var(--ms-w-medium); }
dd .ms-icon { flex:none; inline-size:1rem; block-size:1rem; color:var(--ms-accent); }
.thumbnail { display:block; inline-size:100%; max-block-size:12rem; object-fit:contain; border-radius:var(--ms-radius-sm); background:var(--ms-surface-sunken); }
.thumbnail[hidden] { display:none; }
`];

  state: WorkspaceState = initialWorkspaceState();
  declare run: RunRecord;
  localize?: Localize;
  dates?: DateFormat;
  emit: (intent: WorkspaceIntent) => void = () => {};
  /** The run whose trail this page asked for by itself, once, when it opened. */
  #opened = "";
  /** The trail being read; the player waits for it. */
  #reading: string | null = null;
  #frame = 0;
  /** The point the replay drew last; another one means a tap on the map moved it. */
  #played: TrailPoint | null = null;
  #recording: Recording | null = null;

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders, this.dates);

  focusTitle(): void {
    this.renderRoot.querySelector<HTMLElement>("h3")?.focus();
  }

  #choices(): RunRecord["trails"] {
    const { runs, entry } = this.state.resources;
    // The map's own Robot trail layer draws a clean under way.
    return this.run.ending === "running" ? [] : runTrails(this.run, runs.value?.mapSessionKey ?? entry?.mapSessionKey ?? "");
  }

  /** The trail shown when it is this clean's, with its points. */
  #shown(): Recording | null {
    const { trail } = this.state;
    if (!trail || !this.#choices().some(({ id }) => id === trail.id)) return null;
    if (this.#recording?.trail !== trail) {
      const points = trail.segments.flat();
      const times = trailTimes(points);
      this.#recording = { trail, points, times, colours: trackColours(trail, points, times) };
    }
    return this.#recording;
  }

  #position(points: readonly TrailPoint[]): number {
    const at = this.state.trailPoint ? points.indexOf(this.state.trailPoint) : -1;
    return at < 0 ? points.length - 1 : at;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const previous = changed.get("state");
    // The live trail grows on its own while a past one is read.
    if (previous && (previous.trail !== this.state.trail && this.state.trail?.id !== "live" || previous.notice !== this.state.notice)) this.#reading = null;
    // A hidden page or a catalog change cuts reads off without a result; read again once Activity is back.
    if (previous && this.#reading && (!previous.pageActive && this.state.pageActive
      || previous.resources.runs.status !== "ready" && this.state.resources.runs.status === "ready")) this.#read(this.#reading);
    if (previous && this.#frame && this.state.trailPoint !== this.#played) this.#pause();
    if (changed.has("run") && changed.get("run")?.id !== this.run.id) this.#pause();
    // The map must be in to tell which of a clean's trails belongs on it.
    const choices = this.#choices();
    if (this.#opened === this.run.id || !choices.length || !this.state.resources.entry
      || this.state.resources.scene.status === "loading") return;
    this.#opened = this.run.id;
    const frame = trailFrameKey(this.state);
    if (!this.#shown()) this.#read((choices.find(({ mapSessionKey }) => mapSessionKey === frame) ?? choices[0]!).id);
  }

  protected override updated(): void {
    if (!this.#shown()) this.#pause();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#pause();
  }

  #read(trail: string, snapshotId?: string): void {
    this.#pause();
    this.#reading = trail;
    this.requestUpdate();
    queueMicrotask(() => this.emit({ type: "show-trail", trail, ...(snapshotId ? { snapshotId } : {}) }));
  }

  #pause(): void {
    if (!this.#frame) return;
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.requestUpdate();
  }

  #seek(point: TrailPoint): void {
    this.emit({ type: "inspect-trail-point", point });
  }

  // Steps through recorded points only, at an even pace: a stop doesn't hold the replay up.
  #play(points: readonly TrailPoint[]): void {
    if (this.#frame) return this.#pause();
    const last = points.length - 1;
    const from = this.#position(points);
    let at = from >= last ? 0 : from;
    let before = 0;
    const perSecond = last / Math.min(30, Math.max(6, last / 25));
    const draw = (point: TrailPoint): void => {
      this.#played = point;
      this.#seek(point);
    };
    draw(points[at]!);
    const step = (now: number): void => {
      // A hidden tab stops the frames; the replay goes on from where it was.
      at = Math.min(last, at + perSecond * Math.min(now - (before || now), 100) / 1000);
      before = now;
      const point = points[Math.floor(at)]!;
      if (point !== this.#played) draw(point);
      if (at < last) this.#frame = requestAnimationFrame(step);
      else this.#pause();
    };
    this.#frame = requestAnimationFrame(step);
    this.requestUpdate();
  }

  /** The room a point is in, when the map shown is the one the trail was recorded on. */
  #roomAt(point: TrailPoint): string {
    const map = this.state.resources.scene.value?.metadata;
    if (!map || this.state.trail?.mapSessionKey !== trailFrameKey(this.state)) return "";
    const x = point[0] / map.metersPerCell - map.origin[0];
    const y = point[1] / map.metersPerCell - map.origin[1];
    const rooms = map.rooms.filter(({ boundary }) => pointInPolygon(x, y, boundary));
    return rooms.length === 1 ? rooms[0]!.name : "";
  }

  #player(shown: Recording | null) {
    const points = shown?.points ?? [];
    const times = shown?.times ?? null;
    const position = this.#position(points);
    const point = points[position];
    const when = !point ? "" : typeof point[2] === "number"
      ? formatDateTime(new Date(point[2] * 1000).toISOString(), this.dates, { timeStyle: "short" })
      : this.#t("v4_inspect_point_of", "{number} of {count}", { number: position + 1, count: points.length });
    const where = point ? this.#roomAt(point) : "";
    const go = (index: number) => {
      this.#pause();
      this.#seek(points[Math.max(0, Math.min(index, points.length - 1))]!);
    };
    return html`<div class="player">
      <button class="play ms-btn" type="button" ?disabled=${!point}
        aria-label=${this.#frame ? this.#t("v4_run_pause", "Pause trail") : this.#t("v4_run_play", "Play trail")}
        @click=${() => this.#play(points)}>${icon(this.#frame ? mdiPause : mdiPlay)}</button>
      <input class="ms-range" type="range" min="0" max=${String(times?.at(-1) ?? Math.max(points.length - 1, 1))} step="1" ?disabled=${!point}
        style=${`--trail-colours:${shown?.colours ?? "var(--ms-line-strong),var(--ms-line-strong)"}`}
        .value=${String(times?.[position] ?? Math.max(position, 0))}
        aria-label=${this.#t("v4_run_trail_scrub", "Clean trail")} aria-valuetext=${[when, where].filter(Boolean).join(" · ")}
        @keydown=${(event: KeyboardEvent) => {
          if (!times || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          const forward = (event.currentTarget as HTMLElement).matches(":dir(rtl)") ? "ArrowLeft" : "ArrowRight";
          go(position + (event.key === "ArrowUp" || event.key === forward ? 1 : -1));
        }}
        @input=${(event: Event) => {
          const input = event.currentTarget as HTMLInputElement;
          const index = times ? nearestTime(times, Number(input.value)) : Number(input.value);
          if (times) input.value = String(times[index]);
          go(index);
        }}>
      <output class="ms-meta ms-num" aria-hidden="true">${when}${where ? html` · <bdi>${where}</bdi>` : nothing}&nbsp;</output>
    </div>`;
  }

  /** The path alone, for a trail whose map isn't the one shown. */
  #preview(trail: RunTrail, points: readonly TrailPoint[], label: string) {
    const span = (axis: 0 | 1) => {
      const values = points.map((point) => point[axis]);
      const [low, high] = [Math.min(...values), Math.max(...values)];
      return { middle: (low + high) / 2, size: Math.max(high - low, 0.2) };
    };
    const [x, y] = [span(0), span(1)];
    const scale = Math.min(1320 / x.size, 840 / y.size);
    const project = (point: TrailPoint) =>
      [750 + (point[0] - x.middle) * scale, 500 - (point[1] - y.middle) * scale].map((value) => value.toFixed(2));
    const path = ({ segments }: RunTrail) => segments.filter(({ length }) => length)
      .map((segment) => `M${segment.map((point) => project(point).join()).join("L")}${segment.length > 1 ? "" : "h0"}`).join("");
    const reached = trailUpTo(trail, this.state.trailPoint);
    const { position, heading } = replayPose(trail, this.state.trailPoint)!;
    const place = project(position!).join();
    // A lone point still draws: the round caps make a dot of its zero-length line.
    return svg`<svg class="preview" viewBox="0 0 1500 1000" role="img" aria-label=${label}>
      <path class="rest" d=${path(trail)}></path>
      <path d=${path(reached)}></path>
      ${heading === null ? svg`<circle r="32" transform=${`translate(${place})`}></circle>`
        : svg`<g transform=${`translate(${place}) rotate(${-heading * 180 / Math.PI}) scale(.3)`}>${robotGlyph}</g>`}
    </svg>`;
  }

  /** Whether the map shows this clean's trail, or is about to; its picture would repeat it. */
  #mapped(): boolean {
    if (!this.#choices().length) return false;
    const shown = this.#shown();
    return shown ? shown.points.length > 0 && shown.trail.mapSessionKey === trailFrameKey(this.state)
      : this.#opened !== this.run.id || !!this.#reading;
  }

  #trail() {
    if (this.run.ending === "running") {
      return this.state.trail?.id === "live" || this.state.dataMode !== "live" ? nothing
        : html`<button class="show ms-btn ms-btn--secondary" type="button" @click=${() => this.emit({ type: "show-trail", trail: "live" })}>
          ${this.#t("v4_run_show_trail", "Show trail on map")}</button>`;
    }
    const choices = this.#choices();
    if (!choices.length) return nothing;
    const { history, entry } = this.state.resources;
    const shown = this.#shown();
    const current = shown?.trail.id ?? this.#reading;
    const when = (index: number) => {
      const start = choices[index]!.startedAt ?? this.run.startedAt;
      return start ? formatDateTime(start, this.dates) : this.#t("v4_run_trail_number", "Trail {number}", { number: index + 1 });
    };
    const index = choices.findIndex(({ id }) => id === current);
    const onMap = !!shown && shown.trail.mapSessionKey === trailFrameKey(this.state);
    const saved = shown && !onMap && history.value?.entryId === entry?.entryId
      ? history.value?.floors.flatMap(({ snapshots }) => snapshots)
        .find((snapshot) => !snapshot.imported && snapshot.mapSessionKey === shown.trail.mapSessionKey) : null;
    return html`<section class="card" aria-label=${this.#t("v4_run_trail_scrub", "Clean trail")}>
      ${choices.length > 1 ? html`<div class="choices" role="group" aria-label=${this.#t("v4_run_trails", "Trails from this clean")}>
        ${choices.map(({ id }, choice) => html`<button class="ms-btn ms-btn--secondary" type="button" aria-pressed=${String(id === current)}
          @click=${() => { if (id !== current) this.#read(id); }}>${when(choice)}</button>`)}</div>` : nothing}
      ${shown && !shown.points.length ? html`<p class="ms-meta">${this.#t("v4_run_trail_empty", "No path points were recorded for this trail.")}</p>`
        : !current ? html`<button class="show ms-btn ms-btn--secondary" type="button" @click=${() => {
          const frame = trailFrameKey(this.state);
          this.#read((choices.find(({ mapSessionKey }) => mapSessionKey === frame) ?? choices[0]!).id);
        }}>${this.#t("v4_run_show_trail", "Show trail on map")}</button>`
          : html`${shown && !onMap ? this.#preview(shown.trail, shown.points, this.#t("v4_run_trail_preview", "Path preview from {date}", { date: when(index) })) : nothing}
            ${shown?.points.length === 1 ? nothing : this.#player(shown)}`}
      ${saved ? html`<button class="ms-btn ms-btn--secondary" type="button" @click=${() => this.#read(shown!.trail.id, saved.id)}>
        ${this.#t("v4_run_show_trail_saved_map", "Show trail on saved map")}</button>`
        : shown && !onMap ? html`<p class="ms-meta">${this.#t("v4_run_trail_other_map", "The map for this trail is unavailable.")}</p>` : nothing}
    </section>`;
  }

  #picture(hidden: boolean) {
    const { run, state } = this;
    const src = run.thumbnail && !hidden ? state.runThumbnails[run.thumbnail] : undefined;
    const image = src ? html`<img class="thumbnail" src=${src}
      @error=${(event: Event) => { (event.currentTarget as HTMLImageElement).hidden = true; }}
      @load=${(event: Event) => { (event.currentTarget as HTMLImageElement).hidden = false; }}
      alt=${this.#t("v4_run_map_picture", "The robot's map of this clean")}>` : nothing;
    return run.source === "robot" && run.thumbnail === run.id
      ? coverageControl(state, this.dates, this.#t, this.emit, run.id, image) : image;
  }

  protected override render() {
    const { run } = this;
    const t = this.#t;
    const items = runItems(run);
    const next = runNextStep(run, t);
    const back = t("v4_back_to", "Back to {name}", { name: t("v4_space_activity", "Activity") });
    // A single finished room is already the page's title.
    const starter = runStarterLabel(run, t);
    const plain = run.ending === "finished" && items.length === 1 && !run.planName && items[0]!.result === "completed";
    return html`
      <header>
        <button class="back ms-btn" type="button" aria-label=${back} title=${back}
          @click=${() => this.dispatchEvent(new Event("run-page-back"))}>${icon(iconBack, { directional: true })}</button>
        <h3 tabindex="-1"><bdi>${runTitle(run, t, this.dates)}</bdi></h3>
        <p class="ms-meta">${runWhen(run, t, this.dates)}</p>
        <p class="result">${runOutcome(run, t, this.dates)}</p>
        ${starter ? html`<p class="ms-meta">${starter}</p>` : nothing}
      </header>
      ${this.#trail()}
      ${next ? html`<p class="guidance">${next}</p>` : nothing}
      ${plain ? nothing : html`<section class="card">${items.length ? html`<dl>${items.map(({ name, result }) => html`
        <div><dt><bdi>${name}</bdi></dt>
          <dd ?data-attention=${["interrupted", "problem", "unreachable", "partial"].includes(result)}>
            ${result === "completed" ? icon(mdiCheckCircleOutline) : nothing}${runItemResult(result, t)}</dd></div>`)}</dl>`
        : html`<p class="ms-meta">${t("v4_run_rooms_unknown", "Rooms not reported")}</p>`}</section>`}
      ${this.#picture(this.#mapped())}
      <slot></slot>`;
  }
}

if (!customElements.get(RUN_PAGE_TAG)) customElements.define(RUN_PAGE_TAG, MaticRunPageV4);
