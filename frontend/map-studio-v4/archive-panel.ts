import { switchStyles } from "./switch-styles";
import { repeat } from "lit/directives/repeat.js";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { base, tokens } from "./tokens";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import type { DateFormat, Localize, NoticePlaceholders } from "./contracts";
import { formatDateTime, translate } from "./localize";
import { archiveAction } from "./archive-actions";
import { retentionOptions, type ArchiveAction, type ArchiveCatalog, type ArchiveMutation, type ArchiveRecord } from "./archive-contracts";
import { ARCHIVE_PANEL_TAG } from "./element-tags";


/** Accessible archive presentation. All reads, writes and authoritative readbacks belong to the workspace. */
class MaticArchivePanelV4 extends LitElement {
  static override properties = {
    catalog: { attribute: false }, entryId: { attribute: false }, busy: { type: Boolean },
    authorized: { type: Boolean }, message: { type: String }, error: { type: String },
    localize: { attribute: false }, dates: { attribute: false },
    diagnostics: { attribute: false }, sceneFailed: { type: Boolean }, detailId: { type: String }, showView: { type: Boolean },
    onAction: { attribute: false },
    onView: { attribute: false }, onCompare: { attribute: false }, onCompareNow: { attribute: false }, onRefresh: { attribute: false },
    _selected: { state: true }, _names: { state: true }, _otherDate: { state: true },
  };
  static override styles = [tokens, base, controls, selectControls, switchStyles, css`
    :host { display: block; min-inline-size: 0; }
    .stack, .records { display: grid; gap: var(--ms-space-3); }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ms-space-2); }
    .storage { padding: 0 var(--ms-space-3) var(--ms-space-3); overflow-wrap:anywhere; }
    .storage :is(.toolbar, p):empty { display:none; }
    .duration { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--ms-space-2); }
    .duration select { inline-size:auto; max-inline-size:100%; }
    #auto-save { flex:1; min-inline-size:0; overflow-wrap:anywhere; }
    .storage .record { border:0; border-block-start:1px solid var(--ms-line); border-radius:0; padding:0; }
    .storage .records { gap:0; }
    .storage .record .check { float:inline-start; justify-content:center; inline-size:44px; min-block-size:64px; }
    .storage .record summary { list-style:none; padding-inline-end:24px; position:relative; }
    .record:has(.check) summary { margin-inline-start:44px; }
    .storage .record summary::-webkit-details-marker { display:none; }
    .storage .record summary::after { content:""; position:absolute; inset-inline-end:8px; inset-block-start:44%; width:7px; height:7px; border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:rotate(45deg); }
    .storage .record details[open] summary::after { transform:rotate(225deg); }
    .storage .record summary small { display:block; color:var(--ms-text-quiet); }
    .storage .record details[open] { padding-block-end:var(--ms-space-3); }
    .storage .record:has(details) { display:block; }
    .storage .record .name { clear:both; margin-block-end:var(--ms-space-2); }
    .record { padding: var(--ms-space-3); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); }
    h2, h3, p { margin: 0; }
    .record { display: grid; gap: var(--ms-space-2); }
    .detail { display:grid; gap:var(--ms-space-2); margin-block-end:var(--ms-space-4); }
    .detail .toolbar > button { flex: 1; }
    .detail h3 { overflow-wrap:anywhere; font:var(--ms-t-head); }
    summary { cursor:pointer; min-block-size:44px; padding-block:12px; }
    .name { display: flex; flex-wrap: wrap; align-items: end; gap: var(--ms-space-2); }
    .name label { display: grid; flex: 1 1 10rem; gap: .25rem; }
    input[type=text] { inline-size: 100%; min-inline-size: 0; }
    label { overflow-wrap: anywhere; }
    .check { display: flex; align-items: center; gap: var(--ms-space-2); min-block-size: 44px; }
    button, select { min-block-size: 44px; }
    .error { color: var(--error-color, var(--ms-text)); }
  `];

  catalog: ArchiveCatalog | null = null;
  entryId = "";
  busy = false;
  authorized = false;
  message = "";
  error = "";
  localize?: Localize;
  dates?: DateFormat;
  diagnostics = false;
  detailId = "";
  sceneFailed = false;
  showView = true;
  onAction: (request: ArchiveMutation) => void = () => {};
  onView: (id: string) => void = () => {};
  onCompare: (ids: readonly [string, string]) => void = () => {};
  onCompareNow: (id: string) => void = () => {};
  onRefresh: () => void = () => {};
  _selected: readonly string[] = [];
  _names: Readonly<Record<string, string>> = {};
  _otherDate = "";

  #t(key: string, fallback: string, placeholders?: NoticePlaceholders): string {
    return translate(this.localize, key, fallback, placeholders, this.dates);
  }

  protected override willUpdate(changed: PropertyValues): void {
    const prior = changed.get("catalog") as ArchiveCatalog | null | undefined;
    const catalogChanged = changed.has("catalog") && prior?.generation !== this.catalog?.generation;
    if (catalogChanged || changed.has("entryId") || !this.authorized) {
      this._selected = [];
      this._names = Object.fromEntries(Object.entries(this._names).filter(([id]) => {
        const old = prior?.records.find((row) => row.id === id);
        const current = this.catalog?.records.find((row) => row.id === id);
        return old && current && current.retention !== "trash" && old.contentId === current.contentId && old.name === current.name;
      }));
      if (changed.has("entryId") || !this.authorized) this._names = {};
    }
    if (changed.has("diagnostics") || changed.has("detailId") || changed.has("catalog") || changed.has("authorized")) {
      const choices = this.diagnostics ? this.#otherRecords() : [];
      if (!choices.some((row) => row.id === this._otherDate)) this._otherDate = choices[0]?.id ?? "";
    }
    if (changed.has("diagnostics")) this._selected = [];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this._selected = []; this._names = {};
  }

  #label(row: ArchiveRecord): string { return row.name || formatDateTime(row.createdAt, this.dates); }
  #allowed(): boolean { return this.authorized && !this.busy && this.catalog !== null; }
  #otherRecords(): readonly ArchiveRecord[] {
    return this.catalog?.records.filter((row) => row.id !== this.detailId && row.retention !== "trash" && row.sceneUrl) ?? [];
  }
  #select(id: string, checked: boolean): void {
    if (!this.#allowed()) return;
    this._selected = checked ? [...this._selected.filter((value) => value !== id), id] : this._selected.filter((value) => value !== id);
  }
  #act(action: ArchiveAction, ids: readonly string[], name?: string): void {
    if (!this.#allowed() || !this.catalog) return;
    this.onAction(archiveAction(this.catalog, action, ids, crypto.randomUUID(), name));
  }
  #row(row: ArchiveRecord) {
    return html`<article class="record">
      ${this.diagnostics ? html`<label class="check"><input type="checkbox" aria-label=${this.#label(row)} .checked=${this._selected.includes(row.id)} ?disabled=${this.busy} @change=${(event: Event) => this.#select(row.id, (event.currentTarget as HTMLInputElement).checked)}></label>` : nothing}
      <details>
        <summary>${this.#label(row)}${row.name ? html`<small>${formatDateTime(row.createdAt, this.dates)}</small>` : nothing}</summary>
          <div class="name"><label class="ms-field">${this.#t("v4_archive_name", "Name")}<input type="text" maxlength="128" .value=${this._names[row.id] ?? row.name ?? ""} ?disabled=${this.busy} @input=${(event: Event) => { this._names = { ...this._names, [row.id]: (event.currentTarget as HTMLInputElement).value }; }}></label><button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || this._names[row.id] === undefined || this._names[row.id] === (row.name ?? "")} @click=${() => this.#act("rename", [row.id], this._names[row.id] ?? "")}>${this.#t("v4_archive_save_name", "Save name")}</button></div>
        <div class="toolbar">${this.showView ? html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || !row.sceneUrl} @click=${() => { if (this.#allowed()) this.onView(row.id); }}>${this.#t("v4_archive_view", "View")}</button>` : nothing}</div>
      </details>
    </article>`;
  }

  #detail(row: ArchiveRecord) {
    const choices = this.diagnostics ? this.#otherRecords() : [];
    if (!row.name && !this.diagnostics) return nothing;
    return html`<section class="detail" aria-label=${this.#t("v4_archive_detail", "Saved map details")}>
      ${row.name ? html`<h3>${row.name}</h3>` : nothing}
      ${this.diagnostics ? html`<div class="toolbar">
        <button class="ms-btn ms-btn--secondary" type="button" data-map-action="compare-now" ?disabled=${this.busy || !row.sceneUrl} @click=${() => this.onCompareNow(row.id)}>${this.#t("v4_archive_compare_now", "Compare with now")}</button>
        <label>${this.#t("v4_archive_choose_date", "Compare with date")}
          <select class="ms-select" .value=${this._otherDate} ?disabled=${this.busy || !choices.length}
            @change=${(event: Event) => { this._otherDate = (event.currentTarget as HTMLSelectElement).value; }}>
            ${choices.map((choice) => html`<option value=${choice.id}>${choice.name ? choice.name + " · " : ""}${formatDateTime(choice.createdAt, this.dates)}</option>`)}
          </select>
        </label>
        <button class="ms-btn ms-btn--secondary" type="button" data-map-action="compare-date" ?disabled=${this.busy || !this._otherDate || !row.sceneUrl}
          @click=${() => { if (this._otherDate) this.onCompare([row.id, this._otherDate]); }}>${this.#t("v4_archive_compare_date", "Compare with…")}</button></div>` : nothing}
      ${!this.diagnostics || choices.length ? nothing : html`<p class="ms-meta">${this.#t("v4_archive_no_compare_date", "Save another map before comparing two dates.")}</p>`}
    </section>`;
  }

  protected override render() {
    if (!this.authorized) return html`<div class="stack"><p role="status">${this.#t("v4_archive_admin", "Administrator access is required to manage saved maps.")}</p><button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { if (!this.busy) this.onRefresh(); }}>${this.#t("v4_archive_retry_access", "Retry access")}</button></div>`;
    const catalog = this.catalog;
    if (this.detailId) {
      const row = catalog?.records.find((candidate) => candidate.id === this.detailId && candidate.retention !== "trash" && candidate.sceneUrl);
      return html`<div class="stack" aria-busy=${String(this.busy)}>
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        ${this.message ? html`<p role="status" aria-live="polite">${this.message}</p>` : nothing}
        ${row ? this.#detail(row) : catalog
          ? html`<p role="status">${this.#t("v4_archive_detail_missing", "This saved map is no longer available. Refresh saved maps to check again.")}</p>`
          : this.error ? nothing : html`<p role="status">${this.#t("v4_archive_settings_loading", "Loading map history…")}</p>`}
        ${this.error || this.sceneFailed || (catalog && !row)
          ? html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => this.onRefresh()}>${this.#t("v4_archive_refresh", "Refresh")}</button>`
          : nothing}
      </div>`;
    }
    if (!catalog && !this.error && !this.message) {
      return html`<p role="status" aria-busy="true">${this.#t("v4_archive_settings_loading", "Loading map history…")}</p>`;
    }
    const rows = catalog?.records.filter((row) => row.retention !== "trash") ?? [];
    const selected = this.diagnostics ? rows.filter((row) => this._selected.includes(row.id)) : [];
    return html`<div class="storage stack" aria-busy=${String(this.busy)}>
      <h2 class="ms-sr-only">${this.#t("v4_archive_title", "Map history")}</h2>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      <p role="status" aria-live="polite">${this.busy ? this.#t("v4_archive_pending", "Waiting for saved-map confirmation…") : this.message}</p>
      ${catalog ? html`<section class="summary stack">
        <label class="ms-switch-row">
          <span id="auto-save">${this.#t("v4_archive_auto_save", "Save map history")}</span>
          <button class="ms-switch" type="button" role="switch" aria-labelledby="auto-save"
            aria-checked=${String(!catalog.capturePaused)} ?disabled=${this.busy}
            @click=${() => this.#act(catalog.capturePaused ? "resume_capture" : "pause_capture", [])}></button>
        </label>
        ${!catalog.capturePaused && catalog.retentionDays !== undefined ? html`
          <label class="duration">
            <span>${this.#t("v4_archive_duration", "Keep history for")}</span>
            <select class="ms-select" ?disabled=${this.busy} @change=${(event: Event) => {
              const select = event.currentTarget as HTMLSelectElement;
              const days = retentionOptions.find((value) => String(value) === select.value);
              select.value = String(catalog.retentionDays ?? "");
              if (days && days !== catalog.retentionDays && this.#allowed() && catalog === this.catalog) {
                this.onAction({ action: "set_retention", retentionDays: days, recordIds: [],
                  expectedGeneration: catalog.generation, requestId: crypto.randomUUID() });
              }
            }}>
              ${catalog.retentionDays === null ? html`<option value="" disabled selected>${this.#t("v4_archive_by_space", "Until full")}</option>` : nothing}
              ${retentionOptions.map((days) => html`<option value=${days} .selected=${days === catalog.retentionDays}>
                ${this.#t("v4_archive_days", "{count} days", { count: days })}
              </option>`)}
            </select>
          </label>` : nothing}
        ${!catalog.capturePaused && catalog.capacityBlocked ? html`<p role="status">${this.#t("v4_archive_capacity_blocked", "Automatic history will resume when space is available.")}</p>` : nothing}
        ${!catalog.capturePaused && !catalog.capacityBlocked ? html`<p class="ms-meta">${this.#t("v4_archive_rotation", "Up to 12 maps are saved. Older versions are replaced as space fills up.")}</p>` : nothing}
      </section>
      ${this.showView || this.error ? html`<div class="toolbar">
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { if (!this.busy) this.onRefresh(); }}>${this.#t("v4_archive_refresh", "Refresh")}</button>
      </div>` : nothing}
      ${this.showView ? html`
      ${selected.length ? html`<div class="toolbar">
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || selected.length === 0} @click=${() => { this._selected = []; }}>${this.#t("v4_archive_clear_selection", "Clear selection")}</button>
        ${this.diagnostics ? html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || selected.length !== 2} @click=${() => { if (this.#allowed() && selected[0] && selected[1]) this.onCompare([selected[0].id, selected[1].id]); }}>${this.#t("v4_archive_compare_selected", "Compare selected")}</button>` : nothing}
      </div>` : nothing}
      <div class="records">${rows.length ? repeat(rows, (row) => this.entryId + ":" + row.id, (row) => this.#row(row)) : html`<p>${this.#t("v4_archive_empty", "No saved maps in this view.")}</p>`}</div>
      ` : nothing}`
        : html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { if (!this.busy) this.onRefresh(); }}>${this.#t("v4_archive_refresh", "Refresh")}</button><p>${this.#t("v4_archive_loading", "Saved-map information is not available yet. Refresh to try again.")}</p>`}
    </div>`;
  }
}

if (!customElements.get(ARCHIVE_PANEL_TAG)) customElements.define(ARCHIVE_PANEL_TAG, MaticArchivePanelV4);
