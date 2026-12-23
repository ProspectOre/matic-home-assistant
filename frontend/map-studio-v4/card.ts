import { css, LitElement, nothing, type PropertyValues } from "lit";
import { html, unsafeStatic } from "lit/static-html.js";
import type { CardConfig } from "./card-config";
import { CommonTranslations } from "./common-translations";
import type { HassLike, HassProjection, Localize, WorkspaceState } from "./contracts";
import { controls } from "./controls";
import { MAP_CANVAS_TAG, PANEL_TAG } from "./element-tags";
import { HassAdapter } from "./hass-adapter";
import { hostTransition } from "./host-transition";
import { householdControlStyles, HouseholdControls, householdWork, underway } from "./household-controls";
import { HouseholdMapFeed, householdMapState } from "./household-map";
import { translate } from "./localize";
import { describeMap } from "./map-canvas";
import { PreferenceStore } from "./preferences";
import { statusStyles } from "./shell-styles";
import { initialWorkspaceState, reduceWorkspace } from "./state";
import { ResolvedTheme } from "./theme-probe";
import { base, tokens } from "./tokens";

const CARD_TAG = `${PANEL_TAG}-card`;
const PANEL_PATH = "/matic-map";
const mapCanvasTag = unsafeStatic(MAP_CANVAS_TAG);

const isMatic = (hass: HassLike | undefined, id: string): boolean => hass?.entities?.[id]?.platform === "matic_robot";

/**
 * Home Assistant drops an offline robot's attributes, and with them the entry
 * the card knows it by. Its device still names the entry, so the robot stays
 * itself: offline, rather than missing or replaced by another robot.
 */
const withOfflineRobots = (hass: HassLike | undefined): HassLike | undefined => {
  const offline = Object.entries(hass?.states ?? {}).filter(([id, { state, attributes }]) =>
    id.startsWith("vacuum.") && state === "unavailable" && isMatic(hass, id) && !attributes?.matic_entry_id);
  return offline.length ? { ...hass, states: { ...hass?.states, ...Object.fromEntries(offline.map(([id, entity]) => [id, {
    ...entity, attributes: { ...entity.attributes,
      matic_entry_id: hass?.devices?.[hass.entities?.[id]?.device_id ?? ""]?.primary_config_entry ?? id } }])) } } : hass;
};

/**
 * The dashboard card (PRO-89): the household view's live map and controls, for
 * everyone in the home. The map only shows: a finger on it scrolls the
 * dashboard and a tap opens Matic Map. While the robot works the start
 * buttons leave and the map takes their space.
 */
class MaticMapCardBody extends LitElement {
  static override properties = { hass: { attribute: false }, config: { attribute: false } };

  static override styles = [tokens, base, controls, statusStyles, householdControlStyles, css`
:host { display: block; block-size: 100%; color: var(--ms-text); font-family: var(--ms-font); }
.card { --ms-local: var(--ha-card-background, var(--ms-surface-card)); display: flex; flex-direction: column; block-size: 100%; overflow: hidden; }
.map { position: relative; flex: 1 1 16rem; min-block-size: 9rem; }
.map-canvas { position: absolute; inset: 0; pointer-events: none; }
.open-map { position: absolute; inset: 0; z-index: 1; border-radius: inherit; -webkit-tap-highlight-color: transparent; }
.open-map:focus-visible { outline: 3px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -3px; }
.controls { flex: 0 1 auto; display: grid; gap: var(--ms-space-3); min-block-size: 0; padding: var(--ms-space-3); overflow: auto; }
.controls > .notice, .controls > .clean-bar { margin: 0; }
.robot { margin: 0; font: var(--ms-t-meta); color: var(--ms-text-quiet); overflow-wrap: anywhere; }
`];

  hass?: HassLike;
  config?: CardConfig;
  /** `hass`, in which an offline robot still has its entry. */
  #robots: HassLike | undefined;
  #state: WorkspaceState = initialWorkspaceState();
  #shown: WorkspaceState | null = null;
  #projection: HassProjection | null = null;
  #userKey: string | null = null;
  readonly #adapter = new HassAdapter();
  readonly #preferences = new PreferenceStore();
  readonly #common = new CommonTranslations(this);
  readonly #theme = new ResolvedTheme(this);
  readonly #controls = new HouseholdControls(this, () => this.#robots, () => this.#state);
  readonly #feed = new HouseholdMapFeed(() => this.hass, () => this.requestUpdate());

  override connectedCallback(): void {
    super.connectedCallback();
    this.#feed.connect();
  }

  override disconnectedCallback(): void {
    this.#feed.disconnect();
    super.disconnectedCallback();
  }

  /** Home Assistant sends every state change in the home; the card draws only the robot's. */
  protected override shouldUpdate(changed: PropertyValues<this>): boolean {
    // Off the page it asks for nothing, so a failed load isn't repeated with every state change.
    if (this.isConnected) this.#common.request();
    const before = changed.get("hass");
    const now = this.hass;
    if (!before || !now || changed.size > 1) return true;
    return before.localize !== now.localize || before.themes !== now.themes || before.entities !== now.entities
      || before.connected !== now.connected || before.user !== now.user || before.locale !== now.locale
      || Object.keys(now.states ?? {}).some((id) => before.states?.[id] !== now.states?.[id] && isMatic(now, id));
  }

  protected override willUpdate(): void {
    const { config } = this;
    const hass = this.#robots = withOfflineRobots(this.hass);
    // A robot that is gone keeps its own entity as the key, so the card never shows another robot instead.
    const chosen = config?.entity
      ? hass?.states?.[config.entity]?.attributes?.matic_entry_id ?? config.entity : null;
    const projection = this.#adapter.project(hass, undefined, chosen as string | null);
    if (projection !== this.#projection) {
      this.#projection = projection;
      const user = projection.userKey === this.#userKey ? null : this.#preferences.load(projection.userKey);
      this.#userKey = projection.userKey;
      this.#state = reduceWorkspace(this.#state, hostTransition(projection, this.#state, user));
    }
    const state = this.#state;
    const { entryId } = state.selection;
    const mapped = config?.show_map !== false && this.#controls.mapOffered(entryId);
    this.#feed.follow(mapped ? entryId : null, householdWork(state, hass) || state.activity === "problem");
    // The map offers nothing to do here, whoever looks.
    this.#shown = householdMapState({ ...state, host: { ...state.host, administrator: false } },
      this.#feed, null, this.#shown, underway(state, hass));
    const dark = hass?.themes?.darkMode;
    this.style.colorScheme = dark === true ? "dark" : dark === false ? "light" : "";
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("hass") && changed.get("hass")?.themes !== this.hass?.themes) this.#theme.resolve();
  }

  readonly #open = (event: MouseEvent): void => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, "", (event.currentTarget as HTMLAnchorElement).href);
    // Home Assistant's router listens for this.
    window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
  };

  protected override render() {
    const { hass, config } = this;
    const state = this.#state;
    const t = (key: string, fallback: string) => translate(hass?.localize, key, fallback);
    const view = this.#controls.view(state);
    const { entryId } = state.selection;
    const map = config?.show_map !== false;
    const saved = view.vacuum && config?.show_plans !== false ? this.#controls.plans(view.vacuum) : [];
    const plans = config?.plans?.length ? config.plans.filter((name) => saved.includes(name)) : saved;
    // Otherwise the status says why no clean can start, and has the buttons for one under way.
    const starts = view.ready;
    const scheme = this.style.colorScheme;
    return html`<ha-card class="card">
      ${map && !this.#feed.closed && this.#shown ? html`<div class="map">
        <${mapCanvasTag} class="map-canvas" inert
          .previewMode=${true}
          .state=${this.#shown}
          .scheme=${scheme}
          .localize=${hass?.localize}
          .dates=${this.#projection?.dates}
          @matic-workspace-intent=${(event: Event) => event.stopPropagation()}
          @matic-pose-motion=${(event: Event) => this.#feed.requestMotion(event)}
        ></${mapCanvasTag}>
        <a class="open-map" href=${`${PANEL_PATH}${entryId ? `#robot/${encodeURIComponent(entryId)}` : ""}`} @click=${this.#open}
          aria-label=${t("card_open_map", "Open Matic Map")} aria-describedby="map-description"></a>
        <span id="map-description" hidden>${describeMap(this.#shown, hass?.localize)}</span>
      </div>` : nothing}
      <div class="controls">
        ${state.robots.length > 1 ? html`<p class="robot"><bdi>${state.robotLabel}</bdi></p>` : nothing}
        ${view.now}
        ${view.notice}
        ${starts && config?.show_clean_everything !== false ? view.cleanEverything : nothing}
        ${starts && plans.length ? view.planRows(plans) : nothing}
        ${map && this.#feed.closed && view.vacuum && state.host.robotConnected ? html`<p class="ms-meta" role="status">${t("v4_household_map_unavailable", "Home Assistant can't show the map right now. If this lasts, ask a Home Assistant administrator to check the robot's Map camera.")}</p>` : nothing}
      </div>
    </ha-card>`;
  }
}

if (!customElements.get(CARD_TAG)) customElements.define(CARD_TAG, MaticMapCardBody);

export const createCard = (): HTMLElement => document.createElement(CARD_TAG);

/** Every robot's saved plans, for the editor to offer. */
const savedPlans = (hass: HassLike | undefined): readonly string[] => {
  const options = Object.keys(hass?.entities ?? {})
    .filter((id) => isMatic(hass, id) && hass?.entities?.[id]?.translation_key === "saved_cleaning_plan")
    .flatMap((id) => hass?.states?.[id]?.attributes?.options ?? []);
  return [...new Set(options.filter((name): name is string => typeof name === "string" && name.length > 0))];
};

const LABELS: Readonly<Record<string, (localize: Localize | undefined) => string>> = {
  entity: (localize) => translate(localize, "v4_robot", "Robot"),
  show_map: (localize) => translate(localize, "card_show_map", "Show the map"),
  show_clean_everything: (localize) => translate(localize, "card_show_clean_everything", "Show Clean everything"),
  show_plans: (localize) => translate(localize, "card_show_plans", "Show saved plans"),
  plans: (localize) => translate(localize, "card_plans", "Plans to show"),
};

/** The form Home Assistant's own card editor draws. */
export const cardForm = (hass: HassLike | undefined) => ({
  schema: [
    { name: "entity", required: true, selector: { entity: { filter: { integration: "matic_robot", domain: "vacuum" } } } },
    ...["show_map", "show_clean_everything", "show_plans"].map((name) => ({ name, default: true, selector: { boolean: {} } })),
    { name: "plans", selector: { select: { multiple: true, reorder: true, custom_value: true, mode: "dropdown", options: savedPlans(hass) } } },
  ],
  computeLabel: ({ name }: { readonly name: string }, localize?: Localize) => LABELS[name]?.(localize) ?? name,
  computeHelper: ({ name }: { readonly name: string }, localize?: Localize) => name === "plans"
    ? translate(localize, "card_plans_help", "Leave this empty to show every saved plan.") : undefined,
});
