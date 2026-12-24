import { LitElement, css, html, nothing, type TemplateResult, type PropertyValues } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { mdiClose, mdiFitToScreenOutline, mdiMapClockOutline, mdiMinus, mdiPlus } from "@mdi/js";
import type { DateFormat, WorkspaceIntent, WorkspaceState } from "./contracts";
import { controls } from "./controls";
import { icon } from "./icons";
import { selectControls } from "./select-controls";
import { formatDateTime } from "./localize";
import { base, tokens } from "./tokens";

type Translate = (key: string, fallback: string) => string;
type Session = { id: string; startedAt: string };
type Send = (intent: WorkspaceIntent) => void;

export function coverageControl(state: WorkspaceState, dates: DateFormat | undefined, t: Translate,
  send: Send, initial?: string, preview: TemplateResult | typeof nothing = nothing) {
  const history = state.resources.runs.value;
  const maps = history?.coverageMaps;
  if (!state.host.administrator || !state.host.connected || !history
    || history.entryId !== state.selection.entryId || history.entryId !== state.resources.entry?.entryId
  ) return nothing;
  if (!history.robotHistory || !maps?.length || (initial && !maps.some(map => map.id === initial))) return preview;
  return keyed(JSON.stringify([state.owner?.userKey, history.entryId, initial]), html`
    <matic-cleaning-coverage-v4 .maps=${maps} .pictures=${state.runThumbnails} .initial=${initial}
      .dates=${dates} .t=${t} .send=${send}>${preview}</matic-cleaning-coverage-v4>`);
}

// Each image has its own floor geometry. Never stretch it across today's map.
class CleaningCoverage extends LitElement {
  static override properties = {
    maps: { attribute: false }, pictures: { attribute: false }, initial: { attribute: false },
    dates: { attribute: false }, t: { attribute: false }, send: { attribute: false },
  };
  declare maps: readonly Session[];
  declare pictures: Readonly<Record<string, string>>;
  declare initial?: string;
  declare dates?: DateFormat;
  declare t: Translate;
  declare send: Send;
  #id = "";
  #zoom = 1;
  #missing = false;
  #broken: string | undefined;
  #timer?: number;

  static override styles = [tokens, base, controls, selectControls, css`
    :host { display:block }
    .open { width:100%; gap:10px; justify-content:flex-start }
    .open.preview { display:grid; grid-template-columns:auto 1fr auto; height:auto; block-size:auto;
      text-align:start; padding:10px; border:1px solid var(--ms-line); border-radius:14px }
    ::slotted(img) { grid-column:1 / -1 }
    dialog { padding:16px; border:none; border-radius:20px; width:min(92vw,54rem); height:min(88dvh,54rem);
      --ms-local:var(--ms-surface-card); background:var(--ms-local); color:var(--ms-text); margin:auto; pointer-events:auto }
    dialog[open] { display:grid; grid-template-rows:auto auto minmax(0,1fr) auto auto; gap:10px }
    dialog::backdrop { background:rgb(0 0 0 / .5) }
    header,footer,.key,span { display:flex; align-items:center; gap:8px }
    header { justify-content:space-between; font-size:calc(18rem/14) }
    footer,.key { justify-content:center; flex-wrap:wrap }
    .key { font-size:calc(13rem/14); gap:14px }
    span::before { content:""; width:12px; height:12px; border-radius:4px; background:#409f9f }
    span:nth-child(2)::before { background:#a04789 }
    span:last-child::before { background:#283875; outline:1px solid var(--ms-line-strong) }
    select { width:100% }
    dialog.missing { height:auto }
    .missing :is(.key, footer) { display:none }
    section { overflow:auto; overscroll-behavior:contain; border-radius:12px; background:var(--ms-surface-sunken); touch-action:pan-x pan-y pinch-zoom }
    img { display:block; object-fit:contain; max-width:none }
    p { text-align:center; padding:16px }
  `];

  get #dialog() { return this.renderRoot.querySelector("dialog")!; }

  #select(id: string) {
    window.clearTimeout(this.#timer);
    this.#broken = undefined;
    this.#id = id;
    this.#zoom = 1;
    this.#missing = false;
    if (id && !this.pictures[id]) {
      this.send({ type: "load-run-thumbnail", id });
      this.#timer = window.setTimeout(() => { this.#missing = true; this.requestUpdate(); }, 10000);
    }
    this.requestUpdate();
  }

  #closed() {
    if (!this.isConnected || this.#dialog.open) return;
    this.#select("");
    this.renderRoot.querySelector<HTMLButtonElement>(".open")?.focus({ preventScroll: true });
  }

  override disconnectedCallback() {
    window.clearTimeout(this.#timer);
    this.#id = "";
    super.disconnectedCallback();
  }

  protected override updated(changed: PropertyValues) {
    if (!this.#id) return;
    if (!this.maps.some(map => map.id === this.#id)) this.#dialog.close();
    else if (changed.has("pictures") && !this.pictures[this.#id]) {
      // The image cache signals retry or eviction by publishing a fresh record.
      this.send({ type: "load-run-thumbnail", id: this.#id });
    }
  }

  async #scale(next: number) {
    const view = this.renderRoot.querySelector("section")!;
    const ratio = next / this.#zoom;
    const x = (view.scrollLeft + view.clientWidth / 2) * ratio;
    const y = (view.scrollTop + view.clientHeight / 2) * ratio;
    this.#zoom = next;
    this.requestUpdate();
    await this.updateComplete;
    view.scrollTo(x - view.clientWidth / 2, y - view.clientHeight / 2);
  }

  override render() {
    const t = this.t;
    const title = t("v4_coverage", "Cleaning coverage");
    const url = this.pictures[this.#id];
    const src = url === this.#broken ? undefined : url;
    const size = this.#zoom * 100 + "%";
    const stop = (event: Event) => event.stopPropagation();
    const zoom = (name: string, path: string, next: number) => html`
      <button type="button" class="ms-btn ms-btn--icon" aria-label=${name} title=${name}
        ?disabled=${!src || next < 1 || next > 8 || next === this.#zoom}
        @click=${() => this.#scale(next)}>${icon(path)}</button>`;
    return html`
      <button type="button" class=${this.initial ? "ms-btn open preview" : "ms-btn open"} aria-label=${title} aria-haspopup="dialog"
        @click=${() => { this.#select(this.initial ?? this.maps[0]!.id); this.#dialog.showModal(); }}>
        ${icon(mdiMapClockOutline)}${title}
        ${this.initial ? html`${icon(mdiFitToScreenOutline)}<slot></slot>` : nothing}
      </button>
      <dialog class=${this.#missing && !src ? "missing" : ""} aria-label=${title} @close=${this.#closed} @keydown=${stop}
        @pointerdown=${stop} @wheel=${stop} @click=${stop}>
        <header><strong>${title}</strong>
          <button type="button" class="ms-btn ms-btn--icon" aria-label=${t("v4_close", "Close")}
            @click=${() => this.#dialog.close()}>${icon(mdiClose)}</button>
        </header>
        ${this.#id ? html`
          <select class="ms-select" aria-label=${t("v4_run_clean", "Clean")} @change=${(e: Event) => this.#select((e.target as HTMLSelectElement).value)}>
            ${this.maps.map(map => html`<option value=${map.id} .selected=${this.#id === map.id}>
              ${formatDateTime(map.startedAt, this.dates)}</option>`)}
          </select>
          ${keyed(this.#id, html`<section tabindex="0" aria-label=${title}>
            ${src ? html`<img style="width:${size};height:${size}" src=${src}
              alt=${t("v4_run_map_picture", "The robot's map of this clean")}
              @error=${() => {
                this.#broken = src;
                this.#missing = true;
                this.requestUpdate();
              }}>` : nothing}
            ${!src ? html`<p role="status">
              ${this.#missing ? t("v4_coverage_missing", "No map available for this clean.") : t("v4_workflow_loading", "Loading…")}
            </p>` : nothing}
          </section>`)}
          <div class="key"><span>${t("v4_coverage_vacuum", "Vacuumed")}</span>
            <span>${t("v4_coverage_mop", "Mopped")}</span><span>${t("v4_coverage_both", "Both")}</span></div>
          <footer>${zoom(t("v4_zoom_out", "Zoom out"), mdiMinus, this.#zoom / 2)}
            ${zoom(t("v4_fit_map", "Fit map"), mdiFitToScreenOutline, 1)}
            ${zoom(t("v4_zoom_in", "Zoom in"), mdiPlus, this.#zoom * 2)}</footer>
        ` : nothing}
      </dialog>`;
  }
}
if (!customElements.get("matic-cleaning-coverage-v4")) customElements.define("matic-cleaning-coverage-v4", CleaningCoverage);
