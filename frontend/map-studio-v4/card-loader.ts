// The dashboard card Home Assistant finds by its `custom:matic-map-card` type.
// Home Assistant loads this module on every page, so it holds only what a
// dashboard and the card picker ask before a card shows; the card itself and
// Matic Map's modules load when a dashboard has one. The tag has no version,
// because dashboards store it.
import type { CardConfig } from "./card-config";
import type { HassLike } from "./contracts";
import { translate } from "./localize";

const TAG = "matic-map-card";
type CardModule = typeof import("./card");
type CardBody = HTMLElement & { hass?: HassLike; config?: CardConfig };
interface Suggestion { readonly config: CardConfig }
interface CustomCard {
  readonly type: string; readonly name: string; readonly description: string;
  readonly preview: boolean; readonly documentationURL: string;
  readonly getEntitySuggestion: (hass: HassLike, entityId: string) => Suggestion | null;
}

/** The newest Home Assistant any card was given; the editor asks for its form without one. */
let latest: HassLike | undefined;
let loading: Promise<CardModule> | undefined;
// Built on its own beside the panel's modules, so the path stays as written.
const load = (): Promise<CardModule> => loading ??= import("./card.js" as "./card");

const isRobot = (hass: HassLike | undefined, entityId: string): boolean =>
  entityId.startsWith("vacuum.") && typeof hass?.states?.[entityId]?.attributes?.matic_entry_id === "string";

const configFor = (entity: string | undefined): CardConfig => ({ type: `custom:${TAG}`, ...(entity ? { entity } : {}) });

class MaticMapCard extends HTMLElement {
  #hass: HassLike | undefined;
  #config: CardConfig | undefined;
  #body: CardBody | undefined;

  static getConfigForm = async () => (await load()).cardForm(latest);

  static getStubConfig(hass?: HassLike): Omit<CardConfig, "type"> {
    latest = hass;
    const { type: _, ...config } = configFor(Object.keys(hass?.states ?? {}).find((id) => isRobot(hass, id)));
    return config;
  }

  /** Home Assistant shows what this throws in the card's place. */
  setConfig(config: CardConfig): void {
    if (config.entity !== undefined && !/^vacuum\../u.test(config.entity)) throw new Error("entity must be a vacuum entity");
    if (config.plans !== undefined && !(Array.isArray(config.plans) && config.plans.every((name) => typeof name === "string"))) {
      throw new Error("plans must be a list of plan names");
    }
    this.#config = config;
    if (this.#body) this.#body.config = config;
  }

  set hass(hass: HassLike) {
    this.#hass = latest = hass;
    if (this.#body) this.#body.hass = hass;
  }

  connectedCallback(): void {
    this.style.cssText = "display:block;block-size:100%";
    if (this.#body) return;
    void load().then(({ createCard }) => {
      if (this.#body) return;
      const body = this.#body = createCard() as CardBody;
      if (this.#hass) body.hass = this.#hass;
      if (this.#config) body.config = this.#config;
      this.replaceChildren(body);
    }, () => {
      const card = document.createElement("ha-card");
      card.style.cssText = "display:block;padding:16px";
      card.setAttribute("role", "alert");
      card.textContent = translate(this.#hass?.localize, "card_load_failed", "The Matic Map card didn't load. Reload the page to try again.");
      this.replaceChildren(card);
    });
  }

  getCardSize(): number {
    return this.#config?.show_map === false ? 4 : 10;
  }

  getGridOptions(): Readonly<Record<string, number | "auto">> {
    return this.#config?.show_map === false
      ? { columns: 12, min_columns: 6, rows: "auto" }
      : { columns: 12, min_columns: 6, rows: 8, min_rows: 5 };
  }
}

const host = window as Window & { customCards?: CustomCard[] };
if (!customElements.get(TAG)) {
  const define = (): void => { if (!customElements.get(TAG)) customElements.define(TAG, MaticMapCard); };
  define();
  // In older browsers, Safari before 18.1 among them, Home Assistant replaces
  // the element registry as it starts, and the new one starts empty.
  void customElements.whenDefined("home-assistant").then(define);
  // The picker lists cards before any translation loads.
  (host.customCards ??= []).push({
    type: TAG,
    name: "Matic Map",
    description: "The live map, the robot's status and your saved plans.",
    preview: true,
    documentationURL: "https://github.com/ProspectOre/matic-home-assistant/blob/main/docs/dashboard-card.md",
    getEntitySuggestion: (hass, entityId) => isRobot(hass, entityId) ? { config: configFor(entityId) } : null,
  });
}
