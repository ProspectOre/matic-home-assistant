import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { HassLike } from "./contracts";

// Home Assistant never loads an integration's `common` translations for a
// custom panel or card, so each asks once per connection and language. A rejected
// load keeps its pair recorded and is asked again 30 s later, so while loads
// keep rejecting the panel sends one request every 30 s, with one retry timer
// at a time; a detached panel waits until it is attached again. Hass updates
// never ask more often, and a load that never settles is left alone.
// One request per (connection, language) is enough because Home Assistant's
// frontend changes language in one synchronous call: `_selectLanguage`
// (src/state/translations-mixin.ts) writes the language into hass through
// `_updateHass` (src/state/hass-base-mixin.ts, synchronous assignment) and then
// clears its loaded-integration cache via `_refetchCachedHassTranslations`,
// before Lit delivers that hass to this panel. A request for the new language
// therefore always reaches the backend; no localize-identity guard is needed.
const commonTranslationsRequested = new WeakMap<object, string>();
const NO_CONNECTION: object = {};
const COMMON_RETRY_MS = 30_000;
// Forgets a failed pair so the next update asks again, unless a newer
// language has already replaced it (that load may still be pending).
const forgetFailedPair = (owner: object, language: string): void => {
  if (commonTranslationsRequested.get(owner) === language) commonTranslationsRequested.delete(owner);
};

/** Asks Home Assistant for the integration's `common` strings while its host is on the page. */
export class CommonTranslations implements ReactiveController {
  readonly #host: ReactiveControllerHost & { readonly hass?: HassLike; readonly isConnected: boolean };
  #retry: {
    readonly owner: object;
    readonly language: string;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(host: ReactiveControllerHost & { readonly hass?: HassLike; readonly isConnected: boolean }) {
    this.#host = host;
    host.addController(this);
  }

  hostConnected(): void {
    this.request();
  }

  // A detached host drops its waiting retry and the failed pair with it, so
  // reattaching asks again.
  hostDisconnected(): void {
    if (!this.#retry) return;
    clearTimeout(this.#retry.timer);
    forgetFailedPair(this.#retry.owner, this.#retry.language);
    this.#retry = null;
  }

  request(): void {
    const hass = this.#host.hass;
    const load = hass?.loadBackendTranslation;
    if (!hass || typeof load !== "function") return;
    const owner = hass.connection ?? NO_CONNECTION;
    const language = hass.language ?? "";
    if (commonTranslationsRequested.get(owner) === language) return;
    commonTranslationsRequested.set(owner, language);
    void Promise.resolve().then(() => load.call(hass, "common", "matic_robot")).catch(() => {
      if (commonTranslationsRequested.get(owner) !== language) return;
      // A detached host cannot retry, so it forgets the pair for its reattach.
      if (!this.#host.isConnected) {
        forgetFailedPair(owner, language);
        return;
      }
      // The newest failure owns the one retry timer.
      if (this.#retry) clearTimeout(this.#retry.timer);
      this.#retry = {
        owner,
        language,
        timer: setTimeout(() => {
          this.#retry = null;
          forgetFailedPair(owner, language);
          this.request();
        }, COMMON_RETRY_MS),
      };
    });
  }
}
