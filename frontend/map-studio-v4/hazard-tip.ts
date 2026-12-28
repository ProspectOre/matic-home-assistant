// What a mouse over a pin on the floor shows: the item, its room and when the
// robot first marked it. A tap opens the same details in a card (map-inspect.ts),
// which is also what a screen reader gets.
import { html, noChange, nothing, render } from "lit";
import { AsyncDirective, directive, type ElementPart } from "lit/async-directive.js";
import type { FloorHazard } from "./backend-contracts";
import type { DateFormat, WorkspaceState } from "./contracts";
import { hazardEmoji, hazardLabel, PIN_RADIUS, visibleHazards, type Translate } from "./floor-hazards";
import { inspectAt, REACH_PIXELS, type Inspected } from "./map-inspect";
import { readsWifi } from "./map-layers";
import type { MapPoint } from "./renderer-camera";
import type { RendererController } from "./renderer-controller";
import { formatRelativeDate } from "./time-formats";

const GAP = 6;

export interface TipContext {
  readonly state: WorkspaceState;
  readonly renderer: RendererController;
  readonly t: Translate;
  readonly dates: DateFormat | undefined;
  /** The open card. The item it is about needs no second description. */
  readonly inspected: Inspected | null;
}

class HazardTip extends AsyncDirective {
  #tip: HTMLElement | null = null;
  #context: TipContext | null = null;
  #hovered: FloorHazard | null = null;
  #pointer: MapPoint = { x: 0, y: 0 };
  #frame = 0;
  #listeners: AbortController | null = null;

  override render(_context: TipContext) { return noChange; }

  override update({ element }: ElementPart, [context]: [TipContext]) {
    this.#context = context;
    this.#tip = element as HTMLElement;
    // The element is in the document only after this render.
    if (!this.#listeners) queueMicrotask(() => this.#listen());
    return noChange;
  }

  protected override disconnected(): void {
    this.#hide();
    this.#listeners?.abort();
    this.#listeners = null;
  }

  protected override reconnected(): void {
    this.#listen();
  }

  #listen(): void {
    const map = this.#tip?.closest<HTMLElement>(".map-root");
    if (!map || this.#listeners || !this.isConnected) return;
    const { signal } = this.#listeners = new AbortController();
    const hide = () => this.#hide();
    map.addEventListener("pointermove", (event) => this.#move(event), { signal });
    for (const type of ["pointerleave", "pointerdown", "keydown"]) map.addEventListener(type, hide, { signal });
  }

  #move(event: PointerEvent): void {
    const { state, renderer } = this.#context!;
    const scene = state.resources.scene.value;
    const overMap = event.target instanceof Element && event.target.closest(".scene-window");
    const at = overMap && scene && event.pointerType !== "touch" && !event.buttons && visibleHazards(state).length && !readsWifi(state)
      ? renderer.screenToMap(event.clientX, event.clientY) : null;
    // Exactly what a click here would open. While Wi-Fi shows, a click reads the signal.
    const found = at && scene ? inspectAt(state, scene, at, (point) => renderer.mapToScreen(point)) : null;
    if (found?.kind !== "hazard") return this.#hide();
    this.#pointer = { x: event.clientX, y: event.clientY };
    this.#hovered = found.hazard;
    if (!this.#frame) this.#follow();
  }

  /** Keeps the tip at its pin while the map moves, until the pin leaves the pointer or the map. */
  #follow(): void {
    const { state, renderer, inspected } = this.#context!;
    const tip = this.#tip!;
    const hazard = visibleHazards(state).find(({ id }) => id === this.#hovered!.id);
    const pin = hazard && renderer.mapToScreen(hazard);
    const box = tip.parentElement!.getBoundingClientRect();
    if (!pin || Math.hypot(box.left + pin.x - this.#pointer.x, box.top + pin.y - this.#pointer.y) > REACH_PIXELS
      || (inspected?.kind === "hazard" && inspected.hazard.id === hazard.id)) return this.#hide();
    this.#draw(hazard);
    tip.hidden = false;
    tip.closest<HTMLElement>(".map-root")!.style.cursor = "pointer";
    const { offsetWidth: width, offsetHeight: height } = tip;
    const x = Math.max(GAP, Math.min(pin.x - width / 2, box.width - width - GAP));
    const above = pin.y - PIN_RADIUS - GAP - height;
    tip.style.translate = `${x}px ${above >= GAP ? above : pin.y + PIN_RADIUS + GAP}px`;
    this.#frame = requestAnimationFrame(() => this.#follow());
  }

  #draw({ kind, room, foundAt }: FloorHazard): void {
    const { t, dates } = this.#context!;
    render(html`<strong>${hazardEmoji(kind)} ${hazardLabel(kind, t)}</strong>
      ${room ? html`<span>${room}</span>` : nothing}
      <span class="ms-meta">${t("v4_hazard_found", "First seen")} ${formatRelativeDate(foundAt, dates)}</span>`, this.#tip!);
  }

  #hide(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    if (!this.#tip || this.#tip.hidden) return;
    this.#tip.hidden = true;
    this.#tip.closest<HTMLElement>(".map-root")?.style.removeProperty("cursor");
  }
}

const follow = directive(HazardTip);

export const hazardTip = (context: TipContext) => html`
  <style>
    .hazard-tip { position: absolute; z-index: 2; inset: 0 auto auto 0; display: grid; gap: 0.125rem; box-sizing: border-box; max-inline-size: min(16rem, calc(100% - 12px)); padding: var(--ms-space-2) var(--ms-space-3); font: var(--ms-t-meta); overflow-wrap: anywhere; pointer-events: none; }
    .hazard-tip[hidden] { display: none; }
    .hazard-tip strong { font-weight: var(--ms-w-medium); }
  </style>
  <div class="hazard-tip ms-surface ms-surface--floating" aria-hidden="true" hidden ${follow(context)}></div>`;
