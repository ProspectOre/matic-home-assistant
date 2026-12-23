import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import type { Localize } from "./contracts";
import { controls } from "./controls";
import { icon, iconChevronDown, iconChevronUp } from "./icons";
import { listStyles } from "./list-styles";
import { translate } from "./localize";
import { settings, type Settings } from "./photo-controls-data";
import { privacyForm, privacyStyles } from "./photo-privacy";
import { switchStyles } from "./switch-styles";
import { base, tokens } from "./tokens";

const JSON_PUT = { method: "PUT", headers: { "Content-Type": "application/json" } } as const;

/**
 * The two settings the integration keeps itself, in its options: whether
 * cleans started in the Matic app count toward shared routines, and photo
 * privacy, in the form the Photos tab uses. Home Assistant's own settings
 * page writes the same options, so each read replaces what is shown.
 */
class RobotOptions extends LitElement {
  static override properties = {
    backend: { attribute: false },
    entryId: { attribute: false },
    connected: { attribute: false },
    localize: { attribute: false },
  };

  static override styles = [tokens, base, controls, listStyles, switchStyles, privacyStyles, css`
:host { display: block; min-inline-size: 0; }
.group { border: 1px solid var(--ms-line); }
.photo > button.ms-row { --ms-local: inherit; padding-inline: var(--ms-space-4); border-radius: inherit; }
.photo > :not(button) { padding: 0 var(--ms-space-4) var(--ms-space-3); }
.message { margin: 0; padding: 0 var(--ms-space-4) var(--ms-space-3); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.message .ms-btn { margin-block-start: var(--ms-space-2); }
/* The row above names the form, and a card in a card needs its own ground. */
.privacy { display: grid; }
.privacy > h3 { display: none; }
.privacy h3 { margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.privacy p { margin: 0; }
.privacy .stack, .privacy label { min-inline-size: 0; }
.privacy .stack { display: grid; gap: var(--ms-space-2); }
.privacy .card, .privacy .footer { padding-inline: 0; background: transparent; }
.privacy .setting input[type="number"] { min-block-size: var(--ms-control); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-sm); background: var(--ms-surface-card); color: inherit; font: inherit; }
.privacy .footer { display: flex; flex-wrap: wrap; }
.privacy .footer .ms-btn { flex: 1 1 auto; }
.privacy .check { display: flex; gap: var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); }
`];

  backend!: MaticBackend;
  entryId!: string;
  connected = false;
  localize?: Localize;

  #life = new AbortController();
  #count: boolean | null = null;
  #photo: Settings | null = null;
  #draft: Settings | null = null;
  #open = false;
  // Each request holds only its own controls.
  #countBusy = false;
  #photoBusy = false;
  #countMessage = "";
  #photoMessage = "";

  readonly #t = (key: string, fallback: string): string => translate(this.localize, key, fallback);

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("entryId") || changed.has("backend")) {
      this.#life.abort();
      this.#life = new AbortController();
      this.#count = this.#photo = this.#draft = null;
      this.#countBusy = this.#photoBusy = false;
      this.#open = false;
      this.#countMessage = this.#photoMessage = "";
      if (this.connected) void this.#readCount();
    } else if (changed.has("connected") && this.connected) {
      void this.#readCount();
      if (this.#open && !this.#draft) void this.#readPhoto();
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#life.abort();
  }

  async #sendCount(init: RequestInit): Promise<void> {
    const { signal } = this.#life;
    const value = await this.backend.photoChange(
      `/api/matic_robot/cleaning_options/${encodeURIComponent(this.entryId)}`, init, signal) as { count_app_cleans?: unknown } | null;
    if (typeof value?.count_app_cleans !== "boolean") throw new Error("invalid-options");
    if (!signal.aborted) this.#count = value.count_app_cleans;
  }

  async #readCount(): Promise<void> {
    const { signal } = this.#life;
    try {
      await this.#sendCount({ method: "GET" });
      if (!signal.aborted) this.#countMessage = "";
    } catch {
      if (!signal.aborted) this.#countMessage = this.#t("v4_option_unread", "Couldn’t load this setting. Check the connection, then reopen Robot settings.");
    }
    if (!signal.aborted) this.requestUpdate();
  }

  async #setCount(): Promise<void> {
    if (this.#count === null || this.#countBusy || !this.connected) return;
    const { signal } = this.#life;
    this.#countBusy = true;
    this.#countMessage = this.#t("v4_saving", "Saving…");
    this.requestUpdate();
    try {
      await this.#sendCount({ ...JSON_PUT, body: JSON.stringify({ count_app_cleans: !this.#count }) });
      if (!signal.aborted) this.#countMessage = "";
    } catch {
      if (!signal.aborted) this.#countMessage = this.#t("v4_option_unsaved", "This change wasn't saved. Check the connection and try again.");
    }
    if (signal.aborted) return;
    this.#countBusy = false;
    this.requestUpdate();
  }

  async #sendPhoto(init: RequestInit): Promise<void> {
    const { signal } = this.#life;
    const value = settings(await this.backend.photoChange(
      `/api/matic_robot/photo_gallery/${encodeURIComponent(this.entryId)}/controls`, init, signal));
    if (!signal.aborted) this.#photo = value;
  }

  async #readPhoto(message = ""): Promise<void> {
    const { signal } = this.#life;
    this.#photoBusy = true;
    this.#photoMessage = "";
    this.requestUpdate();
    try {
      await this.#sendPhoto({ method: "GET" });
      if (signal.aborted) return;
      this.#draft = structuredClone(this.#photo);
      this.#photoMessage = message;
    } catch {
      if (signal.aborted) return;
      this.#photoMessage = this.#t("v4_photo_controls_failed", "Couldn’t load photo controls.");
    }
    this.#photoBusy = false;
    this.requestUpdate();
  }

  async #savePhoto(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.#photoBusy || !this.#draft || !this.connected) return;
    const { revision, allowed, blocked, seconds } = this.#draft;
    const { signal } = this.#life;
    this.#photoBusy = true;
    this.#photoMessage = "";
    this.requestUpdate();
    try {
      await this.#sendPhoto({ ...JSON_PUT, body: JSON.stringify({ revision, allowed, blocked, seconds }) });
      if (signal.aborted) return;
      this.#photoBusy = false;
      this.#close(this.#t("v4_photo_saved", "Photo settings saved."));
    } catch (error) {
      if (signal.aborted) return;
      // Someone else's change, or a new map: show it before it can be saved over.
      if (error instanceof BackendError && error.code === "map_changed") {
        await this.#readPhoto(this.#t("v4_photo_stale", "The map or photo settings changed. Review privacy before continuing."));
        return;
      }
      this.#photoBusy = false;
      this.#photoMessage = this.#t("v4_photo_unsaved", "Couldn’t save these settings. Check the connection and try again.");
      this.requestUpdate();
    }
  }

  #close(message = ""): void {
    this.#open = false;
    this.#draft = null;
    this.#photoMessage = message;
    this.requestUpdate();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".photo > button")?.focus());
  }

  #toggle(event: Event): void {
    if (this.#open) { this.#close(); return; }
    this.#open = true;
    // The host moves the opened row to the top of the view (robot-settings.ts #reveal).
    this.dispatchEvent(new CustomEvent("reveal", { detail: event.currentTarget }));
    void this.#readPhoto();
  }

  protected override render() {
    const { connected } = this;
    const count = this.#count;
    const detail = this.#countMessage
      || this.#t("v4_count_app_cleans_detail", "Rooms cleaned from the Matic app or its schedules move shared routines forward.");
    return html`<div class="ms-group group">
      <label class="ms-row ms-switch-row">
        <span class="ms-row__body"><span id="count">${this.#t("v4_count_app_cleans", "Count app-started cleans")}</span>
          <small class="ms-meta" id="count-detail" role="status">${detail}</small></span>
        ${count === null ? nothing : html`<button class="ms-switch" type="button" role="switch"
          aria-labelledby="count" aria-describedby="count-detail" aria-checked=${String(count)}
          aria-disabled=${String(!connected || this.#countBusy)} aria-busy=${this.#countBusy ? "true" : nothing}
          @click=${() => void this.#setCount()}></button>`}
      </label>
      <div class="photo">
        <button class="ms-row" type="button" aria-expanded=${String(this.#open)} ?disabled=${!connected && !this.#open}
          @click=${(event: Event) => this.#toggle(event)}>
          <span class="ms-row__body"><strong>${this.#t("v4_photo_privacy", "Photo privacy")}</strong>
            ${this.#open ? nothing : html`<small>${this.#t("v4_photo_privacy_detail", "Photo checks and no-photo rooms")}</small>`}</span>
          <span class="ms-row__trail">${icon(this.#open ? iconChevronUp : iconChevronDown)}</span>
        </button>
        ${this.#photoMessage ? html`<div class="message" role="status">${this.#photoMessage}
          ${this.#open && !this.#draft ? html`<br><button class="ms-btn" type="button" ?disabled=${!connected}
            @click=${() => void this.#readPhoto()}>${this.#t("v4_retry", "Try again")}</button>` : nothing}</div>` : nothing}
        ${this.#open && this.#photo && this.#draft ? html`<div>${privacyForm(this.#photo, this.#draft, this.#photoBusy || !connected, this.#t,
          () => this.requestUpdate(), () => this.#close(), (event) => void this.#savePhoto(event), () => void this.#readPhoto())}</div>`
          : this.#open && this.#photoBusy ? html`<p class="message" role="status">${this.#t("v4_workflow_loading", "Loading…")}</p>` : nothing}
      </div>
    </div>`;
  }
}

if (!customElements.get("matic-robot-options-v4")) customElements.define("matic-robot-options-v4", RobotOptions);
