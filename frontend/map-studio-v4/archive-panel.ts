import { repeat } from "lit/directives/repeat.js";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { base, tokens } from "./tokens";
import { controls } from "./controls";
import type { DateFormat, Localize, NoticePlaceholders } from "./contracts";
import { formatDateTime, translate } from "./localize";
import { archiveAction, confirmArchiveAction, prepareArchiveConfirmation, type ArchiveConfirmation } from "./archive-actions";
import { ARCHIVE_MAX_FILE_BYTES, type ArchiveAction, type ArchiveCatalog, type ArchiveMutation, type ArchiveRecord } from "./archive-contracts";
import { ARCHIVE_PANEL_TAG } from "./element-tags";


/** Accessible archive presentation. All reads, writes and authoritative readbacks belong to the workspace. */
class MaticArchivePanelV4 extends LitElement {
  static override properties = {
    catalog: { attribute: false }, entryId: { attribute: false }, busy: { type: Boolean },
    authorized: { type: Boolean }, message: { type: String }, error: { type: String },
    localize: { attribute: false }, dates: { attribute: false },
    historyMode: { attribute: false }, diagnostics: { attribute: false }, detailId: { type: String }, showView: { type: Boolean },
    onAction: { attribute: false }, onImport: { attribute: false }, onExport: { attribute: false },
    onView: { attribute: false }, onCompare: { attribute: false }, onCompareNow: { attribute: false }, onRefresh: { attribute: false },
    _selected: { state: true }, _confirmation: { state: true }, _includeKept: { state: true },
    _names: { state: true }, _filter: { state: true }, _notice: { state: true }, _otherDate: { state: true },
  };
  static override styles = [tokens, base, controls, css`
    :host { display: block; min-inline-size: 0; }
    .stack, .records { display: grid; gap: var(--ms-space-3); }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ms-space-2); }
    .storage { padding: 0 var(--ms-space-3) var(--ms-space-3); overflow-wrap:anywhere; }
    .storage :is(.toolbar, p):empty { display:none; }
    .metrics { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,8rem),1fr)); gap:var(--ms-space-3); }
    .metrics p { display:grid; gap:var(--ms-space-2); font:var(--ms-t-meta); }
    .storage .toolbar > p { flex:1 1 9rem; }
    .storage .toolbar > select:first-child { flex:1 1 10rem; inline-size:auto; min-inline-size:0; max-inline-size:100%; }
    .storage input[type=file] { display:block; max-inline-size:100%; }
    .storage .record { border:0; border-block-start:1px solid var(--ms-line); border-radius:0; padding:0; }
    .storage .records { gap:0; }
    .storage .record .check { float:inline-start; justify-content:center; inline-size:44px; min-block-size:64px; }
    .storage .record summary { margin-inline-start:44px; list-style:none; padding-inline-end:24px; position:relative; }
    .storage .record summary::-webkit-details-marker { display:none; }
    .storage .record summary::after { content:""; position:absolute; inset-inline-end:8px; inset-block-start:44%; width:7px; height:7px; border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:rotate(45deg); }
    .storage .record details[open] summary::after { transform:rotate(225deg); }
    .storage .record summary small { display:block; color:var(--ms-text-quiet); }
    .storage .record details[open] { padding-block-end:var(--ms-space-3); }
    .storage .record:has(details) { display:block; }
    .storage .record .name { clear:both; margin-block-end:var(--ms-space-2); }
    .record, .confirm { padding: var(--ms-space-3); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); }
    h2, h3, p { margin: 0; }
    .record { display: grid; gap: var(--ms-space-2); }
    .detail { display: grid; gap: var(--ms-space-3); padding: var(--ms-space-3); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); }
    .detail { margin-block-end:var(--ms-space-3); }
    .detail .toolbar > button { flex: 1; }
    .detail h3 { overflow-wrap:anywhere; font:var(--ms-t-head); }
    summary { cursor:pointer; min-block-size:44px; padding-block:12px; }
    .name { display: flex; flex-wrap: wrap; align-items: end; gap: var(--ms-space-2); }
    .name label { display: grid; flex: 1 1 10rem; gap: .25rem; }
    input[type=text] { inline-size: 100%; min-inline-size: 0; }
    label { overflow-wrap: anywhere; }
    .check { display: flex; align-items: center; gap: var(--ms-space-2); min-block-size: 44px; }
    button, input[type=file], select { min-block-size: 44px; }
    progress { display: block; inline-size: 100%; block-size: .375rem; accent-color: var(--ms-accent); }
    .confirm { border-width: 2px; }
    ul { margin: 0; padding-inline-start: 1.5rem; }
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
  historyMode = false;
  diagnostics = false;
  detailId = "";
  showView = true;
  onAction: (request: ArchiveMutation) => void = () => {};
  onImport: (file: File) => void = () => {};
  onExport: (ids: readonly string[]) => void = () => {};
  onView: (id: string) => void = () => {};
  onCompare: (ids: readonly [string, string]) => void = () => {};
  onCompareNow: (id: string) => void = () => {};
  onRefresh: () => void = () => {};
  _selected: readonly string[] = [];
  _confirmation: ArchiveConfirmation | null = null;
  _includeKept = false;
  _names: Readonly<Record<string, string>> = {};
  _filter = "active";
  _notice = "";
  _otherDate = "";
  #restoreFocus: HTMLElement | null = null;

  #t(key: string, fallback: string, placeholders?: NoticePlaceholders): string {
    return translate(this.localize, key, fallback, placeholders, this.dates);
  }

  protected override willUpdate(changed: PropertyValues): void {
    const prior = changed.get("catalog") as ArchiveCatalog | null | undefined;
    const catalogChanged = changed.has("catalog") && prior?.generation !== this.catalog?.generation;
    const authorizationChanged = changed.has("authorized") && changed.get("authorized") !== this.authorized;
    if (catalogChanged || changed.has("entryId") || !this.authorized) {
      if (this._confirmation) this._notice = this.#t("v4_archive_changed", "Saved maps changed. Review the current selection before continuing.");
      this._selected = [];
      this._confirmation = null;
      this._includeKept = false;
      this._names = Object.fromEntries(Object.entries(this._names).filter(([id]) => {
        const old = prior?.records.find((row) => row.id === id);
        const current = this.catalog?.records.find((row) => row.id === id);
        return old && current && current.retention !== "trash" && old.contentId === current.contentId && old.name === current.name;
      }));
      if (changed.has("entryId") || !this.authorized) { this._filter = "active"; this._notice = ""; this._names = {}; }
    }
    if (changed.has("diagnostics") || changed.has("detailId") || changed.has("catalog") || changed.has("authorized")) {
      const choices = this.diagnostics ? this.#otherRecords() : [];
      if (!choices.some((row) => row.id === this._otherDate)) this._otherDate = choices[0]?.id ?? "";
    }
    if (changed.has("detailId") || authorizationChanged) this._confirmation = null;
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has("_confirmation")) {
      if (this._confirmation) this.renderRoot.querySelector<HTMLElement>(".confirm h3")?.focus();
      else if (this.#restoreFocus?.isConnected) { this.#restoreFocus.focus(); this.#restoreFocus = null; }
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this._selected = []; this._confirmation = null; this._names = {}; this.#restoreFocus = null;
  }

  #label(row: ArchiveRecord): string { return row.name || formatDateTime(row.createdAt, this.dates); }
  #size(bytes: number): string {
    const amount = bytes / (1024 * 1024);
    const format = new Intl.NumberFormat(this.dates?.language, { maximumFractionDigits: 1 });
    return amount > 0 && amount < 0.1 ? "<" + format.format(0.1) : format.format(amount);
  }
  #allowed(): boolean { return this.authorized && !this.busy && this.catalog !== null; }
  #selectedRecords(): readonly ArchiveRecord[] { return this.catalog?.records.filter((row) => this._selected.includes(row.id)) ?? []; }
  #otherRecords(): readonly ArchiveRecord[] {
    return this.catalog?.records.filter((row) => row.id !== this.detailId && row.retention !== "trash" && row.sceneUrl) ?? [];
  }
  #select(id: string, checked: boolean): void {
    if (!this.#allowed()) return;
    this._selected = checked ? [...this._selected.filter((value) => value !== id), id] : this._selected.filter((value) => value !== id);
  }
  #act(action: ArchiveAction, ids: readonly string[], name?: string): void {
    if (!this.#allowed() || !this.catalog) return;
    this._notice = "";
    this.onAction(archiveAction(this.catalog, action, ids, crypto.randomUUID(), name));
  }
  #confirm(action: ArchiveConfirmation["action"], ids: readonly string[], trigger?: EventTarget | null): void {
    if (!this.#allowed() || !this.catalog) return;
    // Safari does not focus buttons on pointer activation. Remember the actual
    // trigger rather than whichever control happened to own focus beforehand.
    this.#restoreFocus = trigger instanceof HTMLElement ? trigger : this.shadowRoot?.activeElement as HTMLElement | null;
    this._confirmation = prepareArchiveConfirmation(this.catalog, action, ids, crypto.randomUUID());
    this._includeKept = false;
  }
  #submitConfirmation(): void {
    if (!this.#allowed() || !this.catalog || !this._confirmation) return;
    try {
      const request = confirmArchiveAction(this._confirmation, this.catalog, this._includeKept);
      this._confirmation = null;
      this.onAction(request);
    } catch { this._confirmation = null; this._notice = this.#t("v4_archive_changed", "Saved maps changed. Review the current selection before continuing."); }
  }

  #import(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !this.#allowed()) return;
    if (file.size > ARCHIVE_MAX_FILE_BYTES) { this._notice = this.#t("v4_archive_file_limit", "Choose an archive no larger than 68 MiB."); return; }
    this.onImport(file);
  }

  #confirmation() {
    const value = this._confirmation;
    if (!value) return nothing;
    const kept = value.records.filter((row) => row.retention === "kept").length;
    const permanent = value.action === "permanent_delete";
    const unkeep = value.action === "unkeep";
    const title = permanent ? this.#t("v4_archive_confirm_permanent", "Permanently delete these saved maps?")
      : unkeep ? this.#t("v4_archive_confirm_unkeep", "Allow automatic replacement?") : value.records.length === 1 ? this.#t("v4_archive_delete_one", "Move this map to Recently deleted?") : this.#t("v4_archive_confirm_delete", "Move these saved maps to Recently deleted?");
    return html`<section class="confirm stack" role="region" aria-labelledby="archive-confirm-title" @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape" && !this.busy) { event.stopPropagation(); this._confirmation = null; } }}>
      <h3 id="archive-confirm-title" tabindex="-1">${title}</h3>
      <ul>${value.records.map((row) => html`<li>${row.name ? row.name + " · " : ""}${formatDateTime(row.createdAt, this.dates)}</li>`)}</ul>
      <p>${permanent ? this.#t("v4_archive_permanent_warning", "This cannot be undone. Exports and backups remain independent copies. Space is reclaimed only after stored data and active readers are released.")
        : unkeep ? this.#t("v4_archive_unkeep_warning", "These maps become eligible for automatic replacement when new history needs space.")
          : this.#t("v4_archive_delete_warning", "You can restore deleted maps from Map history for 24 hours. They still use storage until permanently deleted.")}</p>
      ${kept && !unkeep ? html`<label class="check"><input type="checkbox" .checked=${this._includeKept} ?disabled=${this.busy} @change=${(event: Event) => { this._includeKept = (event.currentTarget as HTMLInputElement).checked; }}>${this.#t("v4_archive_include_kept", "Include {count} explicitly selected kept maps", { count: String(kept) })}</label>` : nothing}
      <div class="toolbar"><button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { this._confirmation = null; }}>${this.#t("v4_archive_cancel", "Cancel")}</button>
      <button class="ms-btn ms-btn--primary ms-btn--danger" type="button" ?disabled=${this.busy || (kept > 0 && !unkeep && !this._includeKept)} @click=${() => this.#submitConfirmation()}>${permanent ? this.#t("v4_archive_permanent", "Delete permanently") : unkeep ? this.#t("v4_archive_unkeep", "Allow replacement") : this.#t("v4_archive_delete", "Move to Recently deleted")}</button></div>
    </section>`;
  }

  #deletedHeading(row: ArchiveRecord) {
    return html`<h3>${this.#label(row)}</h3>
      ${row.name ? html`<time class="ms-meta" datetime=${row.createdAt}>${formatDateTime(row.createdAt, this.dates)}</time>` : nothing}`;
  }

  #row(row: ArchiveRecord) {
    const trash = row.retention === "trash";
    return html`<article class="record">
      ${trash ? this.#deletedHeading(row) : html`<label class="check"><input type="checkbox" aria-label=${this.#label(row)} .checked=${this._selected.includes(row.id)} ?disabled=${this.busy} @change=${(event: Event) => this.#select(row.id, (event.currentTarget as HTMLInputElement).checked)}></label>`}
      ${trash ? html`<p>${row.deletedUntil ? this.#t("v4_archive_restore_until", "Restore until {date}", { date: { date: row.deletedUntil } }) : this.#t("v4_archive_expiry_unknown", "Restore deadline unavailable")}</p>
        <div class="toolbar"><button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => this.#act("restore", [row.id])}>${this.#t("v4_archive_restore", "Restore")}</button><button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${(event: Event) => this.#confirm("permanent_delete", [row.id], event.currentTarget)}>${this.#t("v4_archive_permanent", "Delete permanently")}</button></div>`
        : html`<details>
          <summary>${this.#label(row)}<small>${row.name ? formatDateTime(row.createdAt, this.dates) + " · " : ""}${row.retention === "kept" ? this.#t("v4_archive_kept", "Kept") : this.#t("v4_archive_automatic", "Automatic")}${row.imported ? html` · ${this.#t("v4_archive_imported", "Imported")}` : nothing}</small></summary>
          <div class="name"><label class="ms-field">${this.#t("v4_archive_name", "Name")}<input type="text" maxlength="128" .value=${this._names[row.id] ?? row.name ?? ""} ?disabled=${this.busy} @input=${(event: Event) => { this._names = { ...this._names, [row.id]: (event.currentTarget as HTMLInputElement).value }; }}></label><button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || this._names[row.id] === undefined || this._names[row.id] === (row.name ?? "")} @click=${() => this.#act("rename", [row.id], this._names[row.id] ?? "")}>${this.#t("v4_archive_save_name", "Save name")}</button></div>
        <div class="toolbar">${this.showView ? html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || !row.sceneUrl} @click=${() => { if (this.#allowed()) this.onView(row.id); }}>${this.#t("v4_archive_view", "View")}</button>` : nothing}
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${(event: Event) => row.retention === "kept" ? this.#confirm("unkeep", [row.id], event.currentTarget) : this.#act("keep", [row.id])}>${row.retention === "kept" ? this.#t("v4_archive_unkeep", "Allow replacement") : this.#t("v4_archive_keep", "Keep")}</button>
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { if (this.#allowed()) this.onExport([row.id]); }}>${this.#t("v4_archive_export", "Export")}</button>
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${(event: Event) => this.#confirm("delete", [row.id], event.currentTarget)}>${this.#t("v4_archive_delete", "Move to Recently deleted")}</button></div></details>`}
    </article>`;
  }

  #detail(row: ArchiveRecord) {
    const choices = this.diagnostics ? this.#otherRecords() : [];
    const kept = row.retention === "kept";
    return html`<section class="detail" aria-label=${this.#t("v4_archive_detail", "Saved map details")}>
      <h3>${this.#label(row)}</h3>
      <p class="ms-meta">${kept ? this.#t("v4_archive_protected", "Protected from automatic replacement.") : this.#t("v4_archive_keep_hint", "Keep this map so newer maps won’t replace it.")}</p>
      <div class="toolbar">
        ${this.diagnostics ? html`
        <button class="ms-btn ms-btn--secondary" type="button" data-map-action="compare-now" ?disabled=${this.busy || !row.sceneUrl} @click=${() => this.onCompareNow(row.id)}>${this.#t("v4_archive_compare_now", "Compare with now")}</button>
        <label>${this.#t("v4_archive_choose_date", "Compare with date")}
          <select class="ms-select" .value=${this._otherDate} ?disabled=${this.busy || !choices.length}
            @change=${(event: Event) => { this._otherDate = (event.currentTarget as HTMLSelectElement).value; }}>
            ${choices.map((choice) => html`<option value=${choice.id}>${choice.name || formatDateTime(choice.createdAt, this.dates)} · ${formatDateTime(choice.createdAt, this.dates)}</option>`)}
          </select>
        </label>
        <button class="ms-btn ms-btn--secondary" type="button" data-map-action="compare-date" ?disabled=${this.busy || !this._otherDate || !row.sceneUrl}
          @click=${() => { if (this._otherDate) this.onCompare([row.id, this._otherDate]); }}>${this.#t("v4_archive_compare_date", "Compare with…")}</button>` : nothing}
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${(event: Event) => kept ? this.#confirm("unkeep", [row.id], event.currentTarget) : this.#act("keep", [row.id])}>
          ${kept ? this.#t("v4_archive_unkeep", "Allow replacement") : this.#t("v4_archive_keep", "Keep")}
        </button>
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${(event: Event) => this.#confirm("delete", [row.id], event.currentTarget)}>${this.#t("v4_archive_delete_short", "Delete")}</button>
      </div>
      ${!this.diagnostics || choices.length ? nothing : html`<p class="ms-meta">${this.#t("v4_archive_no_compare_date", "Save another map before comparing two dates.")}</p>`}
    </section>`;
  }

  protected override render() {
    if (!this.authorized) return html`<div class="stack"><p role="status">${this.#t("v4_archive_admin", "Administrator access is required to manage saved maps.")}</p><button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { if (!this.busy) this.onRefresh(); }}>${this.#t("v4_archive_retry_access", "Retry access")}</button></div>`;
    const catalog = this.catalog;
    if (this.detailId || this.historyMode) {
      const deleted = catalog?.records.filter((item) => item.retention === "trash") ?? [];
      const row = catalog?.records.find((candidate) => candidate.id === this.detailId && candidate.retention !== "trash" && candidate.sceneUrl);
      return html`<div class="stack" aria-busy=${String(this.busy)}>
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        ${this.message ? html`<p role="status" aria-live="polite">${this.message}</p>` : nothing}
        ${!this.detailId ? nothing : row ? this.#detail(row) : catalog
          ? html`<p role="status">${this.#t("v4_archive_detail_missing", "This saved map is no longer available. Refresh saved maps to check again.")}</p>
            <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => this.onRefresh()}>${this.#t("v4_archive_refresh", "Refresh")}</button>`
          : html`<p role="status">${this.#t("v4_archive_loading", "Saved-map information is not available yet. Refresh to try again.")}</p>`}
        ${this.#confirmation()}
        ${deleted.length ? html`<details>
          <summary>${this.#t("v4_archive_trash", "Recently deleted")} (${deleted.length})</summary>
          <div class="stack">
            <p class="ms-meta">${this.#t("v4_archive_restore_hint", "Restore returns a map to history. Your live map stays the same.")}</p>
            ${deleted.map((item) => html`<article class="record">
              ${this.#deletedHeading(item)}
              <p class="ms-meta">${item.deletedUntil ? this.#t("v4_archive_restore_until", "Restore until {date}", { date: { date: item.deletedUntil } }) : this.#t("v4_archive_expiry_unknown", "Restore deadline unavailable")}</p>
              <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => this.#act("restore", [item.id])}>${this.#t("v4_archive_restore", "Restore")}</button>
            </article>`)}
          </div>
        </details>` : nothing}
      </div>`;
    }
    const selected = this.#selectedRecords();
    const active = selected.filter((row) => row.retention !== "trash");
    const trash = catalog?.records.filter((row) => row.retention === "trash") ?? [];
    const automatic = catalog?.records.filter((row) => row.retention === "automatic") ?? [];
    const rows = catalog?.records.filter((row) => this._filter === "trash" ? row.retention === "trash" : this._filter === "kept" ? row.retention === "kept" : row.retention !== "trash") ?? [];
    return html`<div class="storage stack" aria-busy=${String(this.busy)}>
      <h2 class="ms-sr-only">${this.#t("v4_archive_title", "Maps and storage")}</h2>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      <p role="status" aria-live="polite">${this.busy ? this.#t("v4_archive_pending", "Waiting for saved-map confirmation…") : this._notice || this.message}</p>
      ${catalog ? html`<section class="summary stack">
        <div class="metrics">
          <p>${this.#t("v4_archive_quota", "{count} of 12 saved maps", { count: String(catalog.usage.recordCount) })}
            <progress aria-label=${this.#t("v4_archive_map_count", "Saved map count")} max="12" .value=${catalog.usage.recordCount}></progress></p>
          <p>${this.#t("v4_archive_size", "{size} of 48 MiB", { size: this.#size(catalog.usage.compressedBytes) })}
            <progress aria-label=${this.#t("v4_archive_storage_used", "Map storage used")} max=${48 * 1024 * 1024} .value=${catalog.usage.compressedBytes}></progress></p>
        </div>
        <div class="toolbar">
          <p>${catalog.capturePaused ? this.#t("v4_archive_paused", "Automatic history is paused.") : this.#t("v4_archive_enabled", "Automatic history")}</p>
          <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy}
            aria-label=${catalog.capturePaused ? this.#t("v4_archive_resume", "Resume automatic history") : this.#t("v4_archive_pause", "Pause automatic history")}
            @click=${() => this.#act(catalog.capturePaused ? "resume_capture" : "pause_capture", [])}>
            ${catalog.capturePaused ? this.#t("v4_archive_resume_short", "Resume") : this.#t("v4_archive_pause_short", "Pause")}
          </button>
        </div>
        ${!catalog.capturePaused && catalog.capacityBlocked ? html`<p role="status">${this.#t("v4_archive_capacity_blocked", "Automatic history will resume when space is available.")}</p>` : nothing}
        ${trash.length || catalog.capacityBlocked ? html`<p class="ms-meta">${this.#t("v4_archive_entry_quota", "Deleted maps use space for 24 hours unless you permanently delete them sooner.")}</p>` : nothing}
        ${catalog.usage.reservedCount || catalog.usage.reservedBytes ? html`<p>${this.#t("v4_archive_reserved", "Capture reservation: {count} slots, {size} MiB", { count: String(catalog.usage.reservedCount), size: this.#size(catalog.usage.reservedBytes) })}</p>` : nothing}
      </section>
      <div class="toolbar">
        <select aria-label=${this.#t("v4_archive_show", "Show")} class="ms-select" .value=${this._filter} ?disabled=${this.busy} @change=${(event: Event) => { this._filter = (event.currentTarget as HTMLSelectElement).value; this._selected = []; this._confirmation = null; }}><option value="active">${this.#t("v4_archive_active", "Saved maps")}</option><option value="kept">${this.#t("v4_archive_kept", "Kept")}</option><option value="trash">${this.#t("v4_archive_trash", "Recently deleted")} (${trash.length})</option></select>
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { if (!this.busy) this.onRefresh(); }}>${this.#t("v4_archive_refresh", "Refresh")}</button>
      </div>
      ${selected.length ? html`<div class="toolbar">
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || automatic.length === 0 || this._filter !== "active"} @click=${() => { this._selected = automatic.map((row) => row.id); }}>${this.#t("v4_archive_select_automatic", "Select all automatic maps")}</button>
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || selected.length === 0} @click=${() => { this._selected = []; }}>${this.#t("v4_archive_clear_selection", "Clear selection")}</button>
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || active.length !== selected.length || active.length === 0} @click=${() => { if (this.#allowed()) this.onExport(active.map((row) => row.id)); }}>${this.#t("v4_archive_export_selected", "Export selected")}</button>
        ${this.diagnostics ? html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || active.length !== 2 || selected.length !== 2} @click=${() => { if (this.#allowed() && active[0] && active[1]) this.onCompare([active[0].id, active[1].id]); }}>${this.#t("v4_archive_compare_selected", "Compare selected")}</button>` : nothing}
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || active.length !== selected.length || active.length === 0} @click=${(event: Event) => this.#confirm("delete", active.map((row) => row.id), event.currentTarget)}>${this.#t("v4_archive_delete_selected", "Move selected to Recently deleted")}</button>
      </div>` : nothing}
      ${this._filter === "trash" && trash.length ? html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy || trash.length === 0} @click=${(event: Event) => this.#confirm("permanent_delete", trash.map((row) => row.id), event.currentTarget)}>${this.#t("v4_archive_empty_trash", "Empty recently deleted")}</button>` : nothing}
      ${this.#confirmation()}
      <div class="records">${rows.length ? repeat(rows, (row) => this.entryId + ":" + row.id, (row) => this.#row(row)) : html`<p>${this.#t("v4_archive_empty", "No saved maps in this view.")}</p>`}</div>
      <details><summary>${this.#t("v4_archive_import_title", "Import an archive")}</summary><p class="ms-meta">${this.#t("v4_archive_privacy", "Archives contain your home’s layout and imagery. Export downloads a local copy; it does not share or delete maps. Imported maps are historical only and cannot restore the robot’s navigation map.")}</p>
      <label>${this.#t("v4_archive_import_file", "Choose a map archive (maximum 68 MiB)")}<input type="file" accept="application/json,.json" ?disabled=${this.busy} @change=${(event: Event) => this.#import(event)}></label></details>`
        : html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.busy} @click=${() => { if (!this.busy) this.onRefresh(); }}>${this.#t("v4_archive_refresh", "Refresh")}</button><p>${this.#t("v4_archive_loading", "Saved-map information is not available yet. Refresh to try again.")}</p>`}
    </div>`;
  }
}

if (!customElements.get(ARCHIVE_PANEL_TAG)) customElements.define(ARCHIVE_PANEL_TAG, MaticArchivePanelV4);
