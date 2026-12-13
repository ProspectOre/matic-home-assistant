import { mdiContentCopy as iconCopy } from "@mdi/js";
import { LitElement, css, html, nothing } from "lit";
import { controls } from "./controls";
import { icon } from "./icons";
import { base, tokens } from "./tokens";
import type { Localize, WorkspaceState } from "./contracts";
import { translate } from "./localize";
import { initialWorkspaceState } from "./state";

const DIAGNOSTICS_TAG = "matic-map-diagnostics-v4";

/** Support details are loaded only when the user opens Map details. */
export class MaticMapDiagnosticsV4 extends LitElement {
  static override properties = {
    state: { attribute: false },
    localize: { attribute: false },
    _copyStatus: { state: true },
  };

  static override styles = [tokens, base, controls, css`
:host { display: block; min-inline-size: 0; }
.stack { padding:0 var(--ms-space-3) var(--ms-space-3); display: grid; gap: var(--ms-space-3); }
.diagnostics { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--ms-space-2) var(--ms-space-3); margin: 0; font: var(--ms-t-meta); }
.diagnostics dt { color: var(--ms-text-quiet); }
.diagnostics dd { text-align:end; overflow-wrap:anywhere; margin: 0; font-weight: var(--ms-w-medium); }
p { margin:0; }
p:empty { display:none; }
summary { cursor:pointer; min-block-size:44px; list-style:none; display:flex; align-items:center; justify-content:space-between; font:var(--ms-t-meta); color:var(--ms-text-quiet); }
summary::-webkit-details-marker { display:none; }
summary::after { content:""; width:7px; height:7px; margin-inline:8px; border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:rotate(45deg); }
details[open] summary::after { transform:rotate(225deg); }
textarea { inline-size:100%; min-block-size:9rem; font:var(--ms-t-meta); }
.ms-btn { min-block-size:44px; }
`];

  state: WorkspaceState = initialWorkspaceState();
  localize?: Localize;
  _copyStatus: "idle" | "copied" | "failed" = "idle";
  #copyTimer: ReturnType<typeof setTimeout> | undefined;

  override disconnectedCallback(): void {
    if (this.#copyTimer !== undefined) clearTimeout(this.#copyTimer);
    this.#copyTimer = undefined;
    super.disconnectedCallback();
  }

  #t(key: string, fallback: string): string {
    return translate(this.localize, key, fallback);
  }

  #verdict(): string {
    const { host, coherence, map, resources } = this.state;
    if (!host.connected) return this.#t("v4_check_ha_offline", "Reconnect to Home Assistant to check the map.");
    if (!host.robotConnected) return this.#t("v4_check_robot_offline", "The robot is offline. Map updates will resume when it reconnects.");
    if (coherence === "booting" || coherence === "verifying") return this.#t("v4_check_pending", "Checking the live map…");
    const reason = resources.entry?.mapBlockReason;
    if (reason === "floor_plan_mismatch" || reason === "floor_plan_unavailable") {
      return this.#t("v4_check_floor_plan", "The robot can’t match this map to the current floor.");
    }
    if (reason === "map_session_unverified") return this.#t("v4_check_session", "The robot hasn’t confirmed the current map yet.");
    if (!map.available || coherence === "unavailable") return this.#t("v4_check_no_map", "The robot is connected, but its live map is unavailable.");
    if (!map.floorCoherent) return this.#t("v4_check_floor", "The robot hasn’t confirmed which floor it’s on.");
    if (coherence !== "current" || !map.sessionVerified || !map.complete || reason || resources.entry?.health !== "ready") {
      return this.#t("v4_check_partial", "The map may be incomplete. If this continues, copy the summary for support.");
    }
    return this.#t("v4_check_current", "Your map is up to date.");
  }

  #supportRows(): ReadonlyArray<readonly [string, string]> {
    const { host, resources } = this.state;
    const entry = resources.entry;
    const connected = this.#t("v4_connected", "Connected");
    const offline = this.#t("v4_offline", "Offline");
    const yes = this.#t("v4_yes", "Yes");
    const no = this.#t("v4_no", "No");
    const seen = this.#t("v4_seen", "Seen");
    const notSeen = this.#t("v4_not_seen", "Not seen");
    const unknown = this.#t("v4_unknown", "Unknown");
    return [
      [this.#t("v4_home_assistant", "Home Assistant"), host.connected ? connected : offline],
      [this.#t("v4_robot", "Robot"), !host.connected ? unknown : host.robotConnected ? connected : offline],
      [this.#t("v4_map_state", "Map status"), String(this.state.coherence)],
      [this.#t("v4_floor_verified", "Floor confirmed"), this.state.map.floorCoherent ? yes : no],
      [this.#t("v4_session_verified", "Map ready"), this.state.map.sessionVerified ? yes : no],
      [this.#t("v4_map_complete", "Map complete"), this.state.map.complete ? yes : no],
      [this.#t("v4_map_health", "Map health"), entry?.health || unknown],
      [this.#t("v4_blocked_by", "Blocked by"), entry?.mapBlockReason?.replaceAll("_", " ") || this.#t("v4_nothing", "Nothing")],
      [this.#t("v4_startup_map", "Startup map check"), entry?.bootstrapState?.replaceAll("_", " ") || unknown],
      [this.#t("v4_startup_photo", "Startup photo layer"), entry?.bootstrapPhotoSeen ? seen : notSeen],
      [this.#t("v4_startup_structure", "Startup structure layer"), entry?.bootstrapStructureSeen ? seen : notSeen],
      [this.#t("v4_startup_failures", "Startup failures"), String(entry?.bootstrapFailures || 0)],
      [this.#t("v4_stream_failures", "Stream failures"), String(entry?.streamFailures || 0)],
      [this.#t("v4_saved_floor_count", "Saved floor count"), String(this.state.floor.classifiedCount)],
    ];
  }

  #setCopyStatus(status: "idle" | "copied" | "failed"): void {
    if (this.#copyTimer !== undefined) clearTimeout(this.#copyTimer);
    this.#copyTimer = undefined;
    this._copyStatus = status;
    if (status === "copied") {
      this.#copyTimer = setTimeout(() => {
        this.#copyTimer = undefined;
        this._copyStatus = "idle";
      }, 2000);
    }
  }

  #legacyCopy(summary: string, restoreTarget?: HTMLElement | null): boolean {
    if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
    const active = restoreTarget ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const textarea = document.createElement("textarea");
    textarea.value = summary;
    textarea.readOnly = true;
    textarea.setAttribute("aria-hidden", "true");
    textarea.style.cssText = "position:fixed;inset-block-start:-1000px;inline-size:1px;block-size:1px;opacity:0";
    document.body.append(textarea);
    textarea.select();
    textarea.setSelectionRange(0, summary.length);
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      textarea.remove();
      active?.focus({ preventScroll: true });
    }
  }

  #summary(): string {
    return this.#supportRows().map(([label, value]) => `${label}: ${value}`).join("\n");
  }

  async #copySummary(source?: EventTarget | null): Promise<void> {
    const summary = this.#summary();
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      try {
        await clipboard.writeText(summary);
        if (this.isConnected) this.#setCopyStatus("copied");
        return;
      } catch {
        // LAN origins can expose the API but reject writes; fall back to selection copy.
      }
    }
    if (!this.isConnected) return;
    if (this.#legacyCopy(summary, source instanceof HTMLElement ? source : null)) {
      this.#setCopyStatus("copied");
      return;
    }
    this.#setCopyStatus("failed");
    await this.updateComplete;
    const field = this.renderRoot.querySelector("textarea");
    field?.focus();
    field?.select();
  }

  protected override render() {
    const copyStatus = this._copyStatus === "copied"
      ? this.#t("v4_copied", "Copied")
      : this._copyStatus === "failed"
        ? this.#t("v4_copy_failed", "Automatic copy failed. Use Copy on the selected text.")
        : "";
    return html`
      <div class="stack">
        <strong aria-live="polite">${this.#verdict()}</strong>
        <p class="ms-meta">${this.#t("v4_support_privacy", "The summary leaves out your map, room names and device IDs.")}</p>
        <button class="ms-btn ms-btn--secondary" type="button" @click=${(event: Event) => void this.#copySummary(event.currentTarget)}>${icon(iconCopy)}<span>${this.#t("v4_copy_summary", "Copy summary")}</span></button>
        <p class="ms-meta" role="status" aria-live="polite">${copyStatus}</p>
        ${this._copyStatus === "failed" ? html`<textarea readonly aria-label=${this.#t("v4_check_summary", "Support summary")}
          @focus=${(event: FocusEvent) => (event.currentTarget as HTMLTextAreaElement).select()}
          .value=${this.#summary()}></textarea>` : nothing}
        <details>
          <summary>${this.#t("v4_check_technical", "Technical details")}</summary>
          <dl class="diagnostics">
            ${this.#supportRows().map(([label, value]) => html`<dt>${label}</dt><dd>${value}</dd>`)}
          </dl>
        </details>
      </div>
    `;
  }
}

if (!customElements.get(DIAGNOSTICS_TAG)) {
  customElements.define(DIAGNOSTICS_TAG, MaticMapDiagnosticsV4);
}
