import { SheetController } from "./sheet-controller";
import { LitElement, adoptStyles } from "lit";
import { shellStyles } from "./shell-styles";
import type { PropertyValues } from "lit";

import type {
  DateFormat,
  AcknowledgeQueueUncertainAction,
  DeleteSharedCadenceAction,
  Localize,
  NoticePlaceholders,
  NoticeTone,
  PrimaryAction,
  QueueChangeAction,
  ResetCadenceAction,
  ColorScheme,
  SaveSettled,
  WorkspaceIntent,
  WorkspaceNotice,
  WorkspaceState,
  Workflow,
} from "./contracts";
import {
  MAP_CANVAS_TAG,
  PLAN_TOOLS_TAG,
  SHELL_TAG,
  SPACE_TAGS,
} from "./element-tags";

import { LazyChunk, reloadInto, takeResume, type ChunkStatus, type ChunkStatusCopy } from "./lazy-chunk";
import type { MaticBackend } from "./backend";
import { isNativeSelectControl } from "./gesture-controller";
import { RovingFocusController } from "./roving-focus";
import { opaque, readColors, resolveFill, resolveTone, rgba, watchTheme, type Channel } from "./theme-probe";
import { deepActiveElement, isVisible } from "./shell-focus";
import { WORKSPACE_ACTION_EVENT, WORKSPACE_INTENT_EVENT, type MaticMapCanvasV4 } from "./map-canvas";
import "./map-canvas";
import { translate } from "./localize";
import type { RendererModuleStatus } from "./renderer-controller";

import { needsDraftConfirmation } from "./draft-navigation";
import { parentOf, spaceOf, spaceTarget, type Space } from "./spaces";
import {
  hasStoppableWork,
  initialWorkspaceState,
} from "./state";
import type { DialogPresentation } from "./dialog-copy";
import { spacesClosed, statusCopy } from "./shell-presentation";
import { renderShell } from "./shell-template";
import { ShellWorkspaceView } from "./shell-workspace-view";
import { ShellHomeSurface } from "./shell-home-surface";

type SpaceModule = typeof import("./space-shell");

const DRAW_OVERLAY_STATUS_COPY: ChunkStatusCopy = {
  loading: { key: "v4_draw_overlay_loading", fallback: "Loading map drawing…" },
  failed: { key: "v4_draw_overlay_failed", fallback: "Map drawing isn't available, so edits are paused. Reload the page to try again." },
};
const AREA_PREVIEW_STATUS_COPY: ChunkStatusCopy = {
  loading: { key: "v4_area_preview_loading", fallback: "Loading the area preview…" },
  failed: { key: "v4_area_preview_failed", fallback: "The map preview isn't available, so you can't review or save this area. Reload the page to try again." },
};

// The open workflow's chunk and element: its space's, or robot settings' from any space.
const chunkOf = (state: WorkspaceState): Space | "robot" => state.workflow === "robot" ? "robot" : spaceOf(state.workflow, state);

const TOAST_MS: Readonly<Record<NoticeTone, number>> = { info: 6000, success: 4000, warning: 6000, error: 10000 };

export class MaticMapShellV4 extends LitElement {
  static override properties = {
    state: { attribute: false },
    backend: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    scheme: { attribute: false },
    roomSelectionStatus: { attribute: false },
    _helpOpen: { state: true },
    _polite: { state: true },
    _alert: { state: true },
    _toast: { state: true },
  };

  static override styles = shellStyles;

  readonly #dialogView = new LazyChunk(this, () => import("./dialog-view"));
  #dialogStylesApplied = false;

  state: WorkspaceState = initialWorkspaceState();
  backend: MaticBackend | null = null;
  localize?: Localize;
  /** How the panel shows timestamps; set by the panel, not part of the snapshot. */
  dates?: DateFormat;
  roomSelectionStatus: ChunkStatus = "idle";
  /**
   * The light or dark scheme the panel picked from Home Assistant ("" for the
   * device's). It changes no document attribute or media query, so watchTheme
   * misses it: a change re-resolves the theme colours here and in the map.
   */
  scheme: ColorScheme = "";

  constructor() {
    super();
    this.#homeSurface = new ShellHomeSurface({
      state: () => this.state, t: this.#t, localize: () => this.localize, dates: () => this.dates,
      home: this.#home, extras: this.#homeExtras, retry: this.#retry, intent: this.#intent,
      dispatchAction: this.#dispatchAction, openWorkflow: (workflow) => this.#workflow(workflow),
      openRobot: this.#openRobot, requestUpdate: () => this.requestUpdate(), updateComplete: () => this.updateComplete,
      focusPanel: () => this.#focusPanel(), renderRoot: () => this.renderRoot as ShadowRoot, setPinRun: (id) => { this.#pinRun = id; },
      roomSelectionStatus: () => this.roomSelectionStatus, retryRoomSelection: (event) => this.#retry(event, "rooms"),
    });
    new RovingFocusController(this, {
      container: () => this.renderRoot?.querySelector<HTMLElement>(".draw-tools") ?? null,
      items: "button",
    });
    new RovingFocusController(this, { container: () => this.renderRoot?.querySelector<HTMLElement>(".space-tabs") ?? null, items: "button", enterSelected: true });
  }

  readonly #sheet = new SheetController(this, {
    state: () => this.state,
    helpOpen: () => this._helpOpen,
    helpReturnsFull: () => this.#helpReturnsFull,
    focusPanel: () => this.#focusPanel(),
    announce: (detent) => this.#announce("_polite", detent === "peek" ? this.#t("v4_workspace_height_peek", "Cleaning panel, collapsed")
      : detent === "half" ? this.#t("v4_workspace_height_half", "Cleaning panel, half height")
      : this.#t("v4_workspace_height_full", "Cleaning panel, full height")),
  });

  readonly #t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string =>
    translate(this.localize, key, fallback, placeholders, this.dates);
  // The help popover (map-help.ts, in the views chunk) is the shell's: it
  // opens from the rail "?" and closes from Close, Escape (after the menu)
  // or a change of workflow or Full map. The canvas renders it
  // beside its "?".
  protected _helpOpen = false;
  #helpLauncher: HTMLElement | null = null;
  #helpReturnsFull = false;
  // The two live regions. Each holds only its newest
  // message: the polite one for detent, status title and non-error notices,
  // the alert one for error notices.
  protected _polite = "";
  protected _alert = "";
  #statusRow: string | null = null;
  #drawOverlayStatus: ChunkStatus = "idle";
  #announced = new Set<"_polite" | "_alert">();
  #dialogAnnouncements: Array<{ readonly region: "_polite" | "_alert"; readonly text: string }> = [];
  // Whether the live regions are in the dialog. A region that moves is inserted
  // empty, so an old message is never read again; a message still in #announced
  // (made in the moving update) is set once the region is connected.
  #liveInDialog = false;
  protected _toast: WorkspaceNotice | null = null;
  // The room the Change this clean controls act on; "" follows the robot.
  // A chunk loads when the first view that needs it opens: a space's with its
  // first workflow (Home's with a shortcut or a queue too), the outline editor
  // with Draw. The shell builds the editor and hands it to the canvas, so the
  // sheet is the one place a failure of either, building included, is said.
  readonly #home = new LazyChunk(this, () => this.#space(import("./home-space")));
  readonly #homeExtras = new LazyChunk(this, () => import("./home-clean-history"));
  readonly #homeSurface!: ShellHomeSurface;
  readonly #plans = new LazyChunk(this, () => this.#space(import("./plans-space")));
  readonly #activity = new LazyChunk(this, () => this.#space(import("./activity-space")));
  readonly #robot = new LazyChunk(this, () => this.#space(import("./robot-settings")));
  readonly #candidates = new LazyChunk(this, async () => {
    const module = await import("./room-candidates");
    const root = this.renderRoot as ShadowRoot;
    adoptStyles(root, [...root.adoptedStyleSheets, module.roomCandidateStyles]);
    return module;
  });
  readonly #drawTools = new LazyChunk(this, () => import("./draw-tools"));
  readonly #mapHelpView = new LazyChunk(this, async () => {
    const help = await import("./map-help");
    help.watchHelpDismissal(this, () => this._helpOpen, () => this.#helpLauncher, () => this.#closeHelp(false));
    return help;
  });
  readonly #outline = new LazyChunk(this, async () => {
    const [{ OutlineEditor }, geometry] = await Promise.all([
      import("./outline-editor"),
      import("./area-outline"),
    ]);
    return new OutlineEditor(geometry);
  });
  // The workflow a Try again reload was pressed in (lazy-chunk.ts).
  #resume = takeResume();
  #toastTimer: ReturnType<typeof setTimeout> | undefined;
  #toastDeadline = 0;
  #toastRemaining = 0;
  #toastHover = false;
  #toastFocus = false;
  #unwatchTheme: (() => void) | null = null;
  #dialogLauncher: HTMLElement | null = null;
  #workspaceLauncher: HTMLElement | null = null;
  // What Discard goes on to: the intent that asked, or Try again's reload.
  #pendingNavigation: WorkspaceIntent | "reload" | null = null;
  #reloadWorkflow: Workflow | null = null;
  // The save Discard changes? started; only that save's own answer settles it.
  #dialogSave: object | null = null;
  // Where a saved dialog goes once the dialog has closed: two dismissals in
  // one task would race the browser history traversal the first one starts.
  #afterDialog: WorkspaceIntent | "reload" | null = null;
  // A plan shortcut's run, until it starts (then home) or its view is left.
  // Home stays on screen meanwhile (owner, 2026-10-14): Run plan needs the
  // plan's Run view in the store (effects.ts run-plan), never on screen.
  #pinRun: string | null = null;
  #workspaceView: ShellWorkspaceView | null = null;
  #workflowStyled = false;
  #candidateFocusPending = false;
  // The tab pressed. It keeps focus, as tabs do, and the sheet's height unless its place starts at peek.
  #tabbed: HTMLElement | null = null;

  #focusRoomCandidates(): void {
    const picker = this.#candidateFocusPending && this.state.roomCandidates.length
      ? this.renderRoot.querySelector<HTMLElement>("[data-room-candidate-picker]") : null;
    if (picker) { picker.focus(); this.#candidateFocusPending = false; }
  }

  readonly #views = (state = this.state): LazyChunk<SpaceModule> =>
    ({ home: this.#home, plans: this.#plans, activity: this.#activity, robot: this.#robot })[chunkOf(state)];
  // Shared space code (space-shell.ts): the open space's, or any loaded one's, so Home keeps a visited space's lines.
  readonly #shared = (state = this.state): SpaceModule | undefined => this.#views(state).value ?? [this.#home, this.#plans, this.#activity, this.#robot].find((chunk) => chunk.value)?.value;

  // The first space brings the workflow, form and list rules (Home's queue
  // controls are a group of rows). The independent Map options module
  // renders its own menu and shared switch rules.
  async #space<T extends SpaceModule>(loading: Promise<T>): Promise<T> {
    const space = await loading;
    if (!this.#workflowStyled) {
      this.#workflowStyled = true;
      adoptStyles(this.renderRoot as ShadowRoot, [...shellStyles, space.shellWorkflowStyles, space.formControls, space.listStyles,
        ...(this.#candidates.value ? [this.#candidates.value.roomCandidateStyles] : [])]);
    }
    return space;
  }

  // Full map asks the browser for full screen
  // and leaves it on exit; leaving the browser's full screen (its own
  // Escape, say) leaves Full map with the same focus return. A browser
  // that refuses keeps the panel-only Full map.
  readonly #fullscreenChange = (): void => {
    if (!document.fullscreenElement && this.state.fullMap) this.#intent({ type: "exit-full-map" });
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.#sheet.connect();
    if (this.hasUpdated) this.#sheet.measure(this.getBoundingClientRect());
    document.addEventListener("fullscreenchange", this.#fullscreenChange);
    this.#resolveTheme();
    this.#unwatchTheme = watchTheme(() => this.#resolveTheme());
  }

  // MS-AXE-03: semantic colours resolved from HA's
  // theme colours (theme-probe.ts): the primary and Stop fill pairs, the
  // focus and selection indicator (3:1 on the card and sunken surfaces) and
  // danger text (4.5:1 on resting, hovered and pressed rows). Forced colours bypass it.
  #resolveTheme(): void {
    const forced = window.matchMedia("(forced-colors: active)").matches;
    const read = readColors(this.renderRoot, {
      accent: "var(--ms-accent)", danger: "var(--ms-danger)", label: "var(--ms-on-accent)",
      card: "var(--ms-surface-card)", sunken: "var(--ms-surface-sunken)",
      hover: "color-mix(in srgb, var(--ms-text) 7%, var(--ms-surface-sunken))",
      pressed: "color-mix(in srgb, var(--ms-text) 14%, var(--ms-surface-sunken))",
    });
    // In the order read. A translucent colour has no single contrast, so it
    // resolves nothing.
    const [accent, danger, label, card, sunken, hover, pressed] = Object.values(read).map(opaque);
    const pair = (fill?: Channel | null) => (forced || !fill || !label ? [] : resolveFill(fill, label));
    const tone = (color: Channel | null | undefined, ratio: number, surface = card) =>
      (forced || !color || !card || !surface ? undefined : resolveTone(color, ratio, [card, surface]));
    // An empty value removes the property, so the CSS falls back to HA's colour.
    const value = (channel?: Channel): string => (channel ? rgba(channel, 1) : "");
    const [accentFill, onAccentFill] = pair(accent);
    const [dangerFill, onDangerFill] = pair(danger);
    const indicator = tone(accent, 3, sunken);
    this.style.setProperty("--ms-resolved-accent-fill", value(accentFill));
    this.style.setProperty("--ms-resolved-on-accent-fill", value(onAccentFill));
    this.style.setProperty("--ms-resolved-danger-fill", value(dangerFill));
    this.style.setProperty("--ms-resolved-on-danger-fill", value(onDangerFill));
    this.style.setProperty("--ms-resolved-indicator", value(indicator));
    this.style.setProperty("--ms-resolved-on-indicator", value(indicator && label ? resolveTone(label, 4.5, [indicator]) : undefined));
    this.style.setProperty("--ms-resolved-danger-text", value(!forced && danger && card && sunken && hover && pressed
      ? resolveTone(danger, 4.5, [card, sunken, hover, pressed]) : tone(danger, 4.5)));
  }

  override disconnectedCallback(): void {
    // Nothing re-arms a toast on reconnect, so it must not outlive the detach.
    this.#hideToast();
    this.#sheet.disconnect();
    this.#unwatchTheme?.();
    this.#unwatchTheme = null;
    document.removeEventListener("fullscreenchange", this.#fullscreenChange);
    super.disconnectedCallback();
  }

  // A live region speaks when its text changes, so the same message twice is
  // written as empty first and set again after that render. A region gets one
  // message per render; a second one waits for the next render, so both are
  // spoken in order.
  #announce(region: "_polite" | "_alert", text: string): void {
    if (this.state.dialog && !this.#liveInDialog
      && (this.#dialogView.status === "idle" || this.#dialogView.status === "loading")) {
      this.#dialogAnnouncements.push({ region, text });
      return;
    }
    if (this.#announced.has(region)) {
      void this.updateComplete.then(() => this.#announce(region, text));
      return;
    }
    this.#announced.add(region);
    const repeat = this[region] === text;
    this[region] = repeat ? "" : text;
    // Read after the write, so this is the render that shows it.
    void this.updateComplete.then(() => {
      this.#announced.delete(region);
      if (repeat && !this[region]) this.#announce(region, text);
    });
  }

  // A status title change, then each new notice object (never a re-render or
  // a language swap), is announced once; a new notice also restarts the toast.
  // Clearing a notice announces nothing.
  protected override willUpdate(changed: PropertyValues<this>): void {
    // The control holding focus before this render. If the render removes or
    // hides it (Stop on its "No button" row, a closed notice or toast),
    // updated() hands focus to the heading rather than let it fall to the
    // page.
    this.#sheet.captureFocus();
    if (!changed.has("state")) return;
    // Home Assistant flips its narrow hint as the panel resizes, but the
    // ResizeObserver can report frames later. Measure now so this render
    // never lays out from the old size and moves a control under a key press.
    const previous = changed.get("state") as WorkspaceState | undefined;
    if (this.isConnected && (!previous || previous.narrowHint !== this.state.narrowHint)) {
      this.#sheet.measure(this.getBoundingClientRect());
    }
    if (!previous) this.#sheet.resetForWorkflow(this.state, false);
    // The untranslated title names the Now bar's status, so only a new status
    // is announced, in the current language.
    const row = statusCopy(this.state).title;
    if (this.#statusRow !== null && row !== this.#statusRow) {
      this.#announce("_polite", statusCopy(this.state, this.localize).title);
    }
    this.#statusRow = row;
    const next = this.state.notice;
    if (next === previous?.notice) return;
    // A workflow change clears a success notice from the slot, but a toast
    // already showing it finishes its timer.
    if (!next && previous?.notice?.tone === "success" && previous.workflow !== this.state.workflow) return;
    this.#hideToast();
    if (!next) return;
    this._toast = next;
    this.#toastRemaining = TOAST_MS[next.tone];
    this.#announce(next.tone === "error" ? "_alert" : "_polite", this.#t(next.key, next.fallback, next.placeholders));
    void this.updateComplete.then(() => {
      if (this.state.notice !== next) return;
      // A toast replaced in place gets no new pointerenter or focusin, so
      // read the live hover and focus before the timer starts.
      const toast = this.renderRoot.querySelector<HTMLElement>("[data-notice-toast]");
      this.#toastHover = Boolean(toast?.matches(":hover"));
      this.#toastFocus = Boolean(toast?.contains(this.shadowRoot?.activeElement ?? null));
      this.#armToast();
    });
  }

  #armToast(): void {
    if (!this._toast || this.#toastTimer !== undefined || this.#toastHover || this.#toastFocus) return;
    this.#toastDeadline = Date.now() + this.#toastRemaining;
    this.#toastTimer = setTimeout(this.#hideToast, this.#toastRemaining);
  }

  #stopToast(): void {
    clearTimeout(this.#toastTimer);
    this.#toastTimer = undefined;
  }

  // Hides only the toast; state.notice and the slot are untouched.
  readonly #hideToast = (): void => {
    this.#stopToast();
    this.#toastHover = false;
    this.#toastFocus = false;
    this._toast = null;
  };

  readonly #holdToast = (event: Event): void => {
    if (event.type === "pointerenter") this.#toastHover = true;
    else this.#toastFocus = true;
    if (this.#toastTimer === undefined) return;
    this.#stopToast();
    this.#toastRemaining = Math.max(0, this.#toastDeadline - Date.now());
  };

  readonly #releaseToast = (event: Event): void => {
    if (event.type === "pointerleave") this.#toastHover = false;
    else if (!(event.currentTarget as Node).contains((event as FocusEvent).relatedTarget as Node | null)) this.#toastFocus = false;
    this.#armToast();
  };

  readonly #closeToast = (): void => {
    this.#hideToast();
    void this.updateComplete.then(() => this.#focusPanel());
  };

  readonly #closeNotice = (): void => {
    this.#intent({ type: "set-notice", notice: null });
    void this.updateComplete.then(() => this.#focusPanel());
  };

  // The slot's Close clears the notice; the toast's control only hides the
  // toast, so it is named for that.
  protected override updated(changed: PropertyValues<this>): void {
    this.#focusRoomCandidates();
    if (this.#dialogView.status === "ready" && !this.#dialogStylesApplied) {
      const styles = this.#dialogView.value?.dialogStyles;
      if (styles) {
        const root = this.renderRoot as ShadowRoot;
        adoptStyles(root, [...root.adoptedStyleSheets, styles]);
        this.#dialogStylesApplied = true;
      }
    }
    // The dialog's first-use chunk and styles load before it becomes modal, so
    // its first visible frame has its complete layout and theme treatment.
    const modal = this.renderRoot.querySelector("dialog");
    if (modal && !modal.open && this.#dialogStylesApplied) modal.showModal();
    if (Boolean(modal) !== this.#liveInDialog) {
      this.#liveInDialog = Boolean(modal);
      for (const region of ["_polite", "_alert"] as const) if (!this.#announced.has(region)) this[region] = "";
      this.requestUpdate();
      void this.updateComplete.then(() => this.#flushDialogAnnouncements());
    }
    if (this.#dialogView.status === "failed") void this.updateComplete.then(() => this.#flushDialogAnnouncements());
    if (changed.has("scheme") && changed.get("scheme") !== undefined) this.#resolveTheme();
    this.#sheet.afterRender();
    if (changed.has("state")) {
      const tabbed = this.#tabbed;
      this.#tabbed = null;
      // Home's render records whether it offers Choose rooms (#roomsOffered),
      // so consume a reload resume only after the current state has rendered.
      this.#resumeWorkflow();
      const previous = changed.get("state") as WorkspaceState | undefined;
      if (this.state.comparisonActive && !previous?.comparisonActive) this.#sheet.setDetent("full");
      if (this.state.roomCandidates.length && !previous?.roomCandidates.length) {
        this.#candidateFocusPending = true;
        this.#focusRoomCandidates();
      } else if (!this.state.roomCandidates.length && previous?.roomCandidates.length) {
        this.#candidateFocusPending = false;
        this.renderRoot.querySelector(MAP_CANVAS_TAG)?.shadowRoot?.querySelector<HTMLElement>(".map-root")?.focus();
      }
      // A shortcut's run returns home once it starts; one that is idle (its
      // check was refused, or nothing took the action) shows its Run view
      // with the reason, and a later Run plan there no longer jumps home.
      if (this.#pinRun && (this.state.workflow !== "plan" || this.state.selection.planId !== this.#pinRun)) this.#pinRun = null;
      else if (this.#pinRun && (this.state.command === "starting" || hasStoppableWork(this.state))) {
        this.#pinRun = null;
        this.#emit({ type: "open-workflow", workflow: "none" });
      } else if (this.#pinRun && this.state.command === "idle") this.#revealRun();
      if (previous?.precisionOpen && !this.state.precisionOpen) {
        this.#brushLauncher()?.focus();
      }
      if (this._helpOpen && previous && (previous.workflow !== this.state.workflow || previous.fullMap !== this.state.fullMap)) {
        this.#closeHelp(false);
      }
      if (previous?.fullMap && !this.state.fullMap) {
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
        const launcher = this.#workspaceLauncher;
        this.#workspaceLauncher = null;
        // Left for another place (robot settings, a run, state.ts open-run),
        // that place's focus rule below decides.
        if (previous.workflow === this.state.workflow) void this.updateComplete.then(() => {
          requestAnimationFrame(() => {
            const target = this.renderRoot.querySelector<HTMLElement>(".workspace-toggle")
              ?? this.renderRoot.querySelector<HTMLElement>(".nav--menu")
              ?? (launcher?.isConnected ? launcher : null);
            target?.focus({ preventScroll: true });
          });
        });
      }
      if (previous && !previous.fullMap && this.state.fullMap) {
        // Pointer activation does not focus buttons in Safari. Keep keyboard
        // dismissal inside this shell after the layout changes to full map.
        void this.updateComplete.then(() => {
          const launcher = this.#workspaceLauncher;
          requestAnimationFrame(() => {
            const target = this.renderRoot.querySelector<HTMLElement>(".workspace-toggle")
              ?? (launcher?.isConnected ? launcher : null);
            target?.focus({ preventScroll: true });
          });
        });
      }
      if (!previous?.dialog && this.state.dialog) {
        this.#afterDialog = null;
        if (this.state.dialog === "discardDraft" && !this.#pendingNavigation && previous) {
          // Browser Back opens this dialog in the history controller, outside
          // #intent. Capture the view Back was leaving before a save changes it.
          if (previous.workflow === "plan") {
            this.#pendingNavigation = previous.planDraft.id !== null && previous.planView === "edit"
              ? { type: "set-plan-view", view: "run" }
              : { type: "open-workflow", workflow: "plans" };
          } else {
            this.#pendingNavigation = { type: "dismiss-top-layer" };
          }
        }
        const active = deepActiveElement(this.shadowRoot || document);
        if (active?.hasAttribute("data-dialog-launcher")) this.#dialogLauncher = active;
      } else if (previous?.dialog && !this.state.dialog) {
        if (previous.dialog === "discardDraft") {
          // Browser Back dismisses the dialog through the layer controller,
          // bypassing the button/keyboard handler. Clear the pending intent
          // and restore the native selector so it cannot show a floor that
          // the store did not select. A save in flight keeps it: its answer
          // decides whether the navigation goes on.
          if (!this.#dialogSave) this.#pendingNavigation = null;
          this.#restoreSelectors();
          const next = this.#afterDialog;
          this.#afterDialog = null;
          this.#continue(next);
        }
        // Safari does not focus a button on a pointing-device click. Use the
        // explicit workflow launcher if there was no nested active element.
        const launcher = this.#dialogReturn(previous);
        this.#dialogLauncher = null;
        // One rule: try the launcher, then, if closing the dialog left focus
        // on the page body (the launcher is gone or hidden, or Safari gave a
        // clicked Cancel no focus to move), hand it to the panel. Focus the
        // user moved elsewhere in the document is left alone.
        void this.updateComplete.then(() => {
          requestAnimationFrame(() => {
            const active = deepActiveElement(document);
            let target: Node | null = active;
            while (target && target !== this) {
              const root = target.getRootNode();
              target = root instanceof ShadowRoot ? root.host : null;
            }
            if (active && active !== document.body && target !== this) return;
            launcher?.focus({ preventScroll: true });
            const body = !document.activeElement || document.activeElement === document.body;
            if (!this.shadowRoot?.activeElement && body) this.#focusPanel();
          });
        });
      }
      // A tab keeps the sheet's height and its own focus, and says where it
      // landed. A place that starts at peek (a drawing) still starts there,
      // so the sheet does not cover the map it needs.
      if (previous && tabbed && previous.workflow !== this.state.workflow) {
        this.#sheet.resetForWorkflow(this.state, true, "peek");
        const view = this.#workspaceView;
        if (view) this.#announce("_polite", view.workflowCopy(this.state).title);
        // WebKit does not focus a tapped button; at peek the tab bar is gone.
        void this.updateComplete.then(() => (isVisible(tabbed) ? tabbed.focus({ preventScroll: true }) : this.#focusPanel()));
      }
      if (previous && !this.#pinRun && !tabbed && (previous.workflow !== this.state.workflow || previous.planView !== this.state.planView)) {
        this.#sheet.resetForWorkflow(this.state, true);
        const state = this.state;
        // Back from robot settings, or a robot switch there, the robot's
        // name takes focus; a run or a link opened from them takes its own. Leaving a plan view or a place a space's root opened,
        // the control that led there takes focus once the space has rendered
        // it; else, at once, the heading, so a key pressed straight away
        // still reaches the shell.
        void this.updateComplete.then(() => {
          if (previous.workflow === "robot" && (state.workflow === parentOf(previous)
            || state.selection.entryId !== previous.selection.entryId)) return this.#focusPanel(".robot-name");
          if (state.workflow === "none") return this.#homeSurface.focusLauncher();
          const root = state.workflow === "plans" || state.workflow === "runs";
          if (!root && previous.workflow !== "plan" && previous.workflow !== "draw" && previous.workflow !== "areaReview") return this.#focusPanel();
          requestAnimationFrame(() => {
            const focus = state.workflow === "runs" ? this.#activity.value?.focusActivityTarget : this.#plans.value?.focusPlanTarget;
            if (!focus?.(previous, state, this.renderRoot, isVisible)) this.#focusPanel();
          });
        });
      }
    }
  }

  #flushDialogAnnouncements(): void {
    const pending = this.#dialogAnnouncements.shift();
    if (!pending) return;
    this.#announced.delete(pending.region);
    this.#announce(pending.region, pending.text);
    void this.updateComplete.then(() => this.#flushDialogAnnouncements());
  }

  // A refused shortcut run: the Run view home was standing in for takes the
  // panel (home and Run share a sheet height) and its heading takes focus.
  #revealRun(): void {
    this.#pinRun = null;
    this.requestUpdate();
    void this.updateComplete.then(() => this.#focusPanel());
  }

  // MS-AXE-02: a scroller that overflows with nothing inside to Tab to is
  // itself a tab stop, so a keyboard can scroll it. The pinned top is then a
  // group named by the h2; the body below it is already the region of that
  // name, and landmark names must be unique. A focused scroller
  // keeps its stop until it loses focus, so focus never falls to the page.
  // The heading, else the primary; in Full map neither shows, so the control
  // that leaves it, which Full map entry focuses too. `first` goes before them.
  #focusPanel(...first: string[]): void {
    [...first, ".panel-heading h2", ".action-bar .ms-btn--primary", ".workspace-toggle"]
      .map((selector) => this.renderRoot.querySelector<HTMLElement>(selector))
      .find(isVisible)?.focus({ preventScroll: true });
  }

  #brushLauncher(): HTMLElement | null {
    const own = this.renderRoot.querySelector<HTMLElement>(".draw-brush");
    if (isVisible(own)) return own;
    const canvas = this.renderRoot.querySelector<HTMLElement>(MAP_CANVAS_TAG);
    return canvas?.shadowRoot?.querySelector<HTMLElement>(".draw-brush") ?? null;
  }

  /** A link's step (space-link.ts) as a tap: it drops the resumed workflow, a draft asks first (false), and a room's card opens on the map. */
  followLink(step: WorkspaceIntent | { readonly room: string }): boolean {
    this.#resume = null;
    if ("room" in step) this.renderRoot.querySelector<MaticMapCanvasV4>(MAP_CANVAS_TAG)?.inspectRoom(step.room);
    else this.#intent(step);
    return this.#pendingNavigation !== step;
  }

  readonly #intent = (intent: WorkspaceIntent): void => {
    if (needsDraftConfirmation(this.state, intent)) {
      this.#pendingNavigation = intent;
      this.#intent({ type: "open-dialog", dialog: "discardDraft" });
      return;
    }
    if (intent.type === "inspect-trail-point") {
      this.renderRoot.querySelector<MaticMapCanvasV4>(MAP_CANVAS_TAG)?.inspectTrailPoint(intent.position);
      return;
    }
    this.#emit(intent);
  };

  #emit(intent: WorkspaceIntent): void {
    this.dispatchEvent(new CustomEvent<WorkspaceIntent>(WORKSPACE_INTENT_EVENT, {
      detail: intent,
      bubbles: true,
      composed: true,
    }));
  }

  #action(action: PrimaryAction): void {
    if (!action.enabled) return;
    if (this.state.map.available && this.#drawOverlayStatus !== "ready"
      && (action.id === "review-area" || action.id === "save-area")) return;
    if (action.id === "redraw") {
      this.#intent({ type: "open-workflow", workflow: "draw" });
      return;
    }
    this.#dispatchAction(action.id);
  }

  // Opening a workflow any other way than from a home launcher clears the
  // launcher, so Back lands on the heading. Back does
  // not come through here.
  #workflow(workflow: Workflow, launcher?: EventTarget | null): void {
    this.#resume = null;
    this.#homeSurface.clearLauncher();
    this.#leave({ type: "open-workflow", workflow }, launcher);
  }

  #leave(intent: WorkspaceIntent, launcher?: EventTarget | null): void {
    // Retain a pointer launcher explicitly: Safari does not focus clicked
    // buttons, and the collapsed sheet's heading is not a visible fallback.
    if (launcher instanceof HTMLElement && needsDraftConfirmation(this.state, intent)) {
      this.#dialogLauncher = launcher;
    }
    this.#intent(intent);
  }

  // Once the floor is located, reopens the resumed workflow as a tap would,
  // only while it is offered: Rooms while Home offers Choose rooms, Photos with
  // the backend, a space's list or robot settings while the spaces are open.
  // Otherwise the user stays on Home. Opening anything first drops it.
  #resumeWorkflow(): void {
    const workflow = this.#resume;
    const { coherence, workflow: open } = this.state;
    if (!workflow || (open === "none" && (coherence === "booting" || coherence === "verifying"))) return;
    if (open !== "none") {
      this.#resume = null;
      return;
    }
    if (workflow === "rooms" ? !this.#homeSurface.roomsOffered : spacesClosed(this.state) || (workflow === "photos" && !this.backend)) return;
    if (/^(rooms|plans|areas|runs|photos|history|robot)$/u.test(workflow)) {
      this.#resume = null;
      this.#workflow(workflow as Workflow);
    } else if (workflow === "draw") {
      this.#resume = null;
      // A new drawing opens from Your areas' New area, so it resumes
      // the same road: Your areas, then Draw, with Back stepping through both.
      this.#workflow("areas");
      this.#intent({ type: "open-workflow", workflow: "draw" });
    }
  }

  // Every Try again (chunkStatus) reloads the page, which loses a dirty
  // draft, so it asks first, as every other way out of the workflow does.
  readonly #retry = (event: Event, resumeWorkflow = this.state.workflow): void => {
    this.#reloadWorkflow = resumeWorkflow;
    if (!needsDraftConfirmation(this.state, { type: "open-workflow", workflow: "none" })) {
      this.#reloadWorkflow = null;
      reloadInto(resumeWorkflow);
      return;
    }
    this.#dialogLauncher = event.currentTarget as HTMLElement;
    this.#pendingNavigation = "reload";
    this.#intent({ type: "open-dialog", dialog: "discardDraft" });
  };

  readonly #drawOverlayStatusChanged = (status: RendererModuleStatus): void => {
    if (this.#drawOverlayStatus === status) return;
    this.#drawOverlayStatus = status;
    this.requestUpdate();
  };

  // The worst of the chunks `workflow` needs, each requested as it opens.
  #tools(workflow: Workflow): ChunkStatus {
    const views = this.#views();
    views.request();
    const statuses = [views.status];
    if (workflow === "draw") {
      this.#outline.request();
      this.#drawTools.request();
      statuses.push(this.#outline.status, this.#drawTools.status);
    }
    if ((workflow === "draw" || workflow === "areaReview") && this.state.map.available) {
      statuses.push(this.#drawOverlayStatus);
    }
    return statuses.includes("failed") ? "failed" : statuses.every((status) => status === "ready") ? "ready" : "loading";
  }

  #workflowStatusCopy(workflow: Workflow): ChunkStatusCopy | undefined {
    const copy = workflow === "draw" ? DRAW_OVERLAY_STATUS_COPY
      : workflow === "areaReview" ? AREA_PREVIEW_STATUS_COPY : undefined;
    if (!copy) return undefined;
    if (this.#drawOverlayStatus === "failed") return copy.failed ? { failed: copy.failed } : undefined;
    if (this.#drawOverlayStatus !== "ready") return copy.loading ? { loading: copy.loading } : undefined;
    return undefined;
  }

  #discardAndContinue(): void {
    const pending = this.#pendingNavigation;
    this.#pendingNavigation = null;
    if (pending === "reload") {
      const workflow = this.#reloadWorkflow ?? this.state.workflow;
      this.#reloadWorkflow = null;
      reloadInto(workflow);
      return;
    }
    // A plan chosen while an area is drawn (a link) discards the area as leaving it would.
    if ((pending?.type === "select-plan" && this.state.workflow === "plan") || pending?.type === "select-area") {
      this.#intent({ type: "patch-plan-draft", patch: { dirty: false } });
      this.#intent({ type: "patch-area-draft", patch: { dirty: false } });
      this.#intent({ type: "dismiss-top-layer" });
    } else {
      this.#intent({ type: "discard-draft" });
    }
    if (pending && pending.type !== "dismiss-top-layer") queueMicrotask(() => this.#emit(pending));
  }

  // The save Discard changes? started has answered. Saved, the
  // dialog closes and the navigation that asked goes on without discarding;
  // not saved, it closes and the user stays with the draft. The answer comes
  // from inside the write, so this waits a task for the state it left.
  readonly #dialogSaveSettled = (token: object, saved: boolean): void => {
    setTimeout(() => {
      if (this.#dialogSave !== token) return;
      this.#dialogSave = null;
      this.requestUpdate();
      const next = saved ? this.#pendingNavigation : null;
      this.#pendingNavigation = null;
      if (this.state.dialog !== "discardDraft") return this.#continue(next);
      this.#afterDialog = next;
      this.#dismissDialog();
    });
  };

  #continue(next: WorkspaceIntent | "reload" | null): void {
    if (next === "reload") reloadInto(this.state.workflow);
    // The draft this shell holds may still read dirty for a render, so the
    // intent skips the confirmation the saved draft no longer needs.
    else if (next) this.#emit(next);
  }

  readonly #keepDraft = (): void => {
    // A save from the dialog is in flight; it closes the dialog itself.
    if (this.state.command === "pending" || this.#dialogSave) return;
    this.#pendingNavigation = null;
    this.#dismissDialog();
    this.#restoreSelectors();
  };

  #restoreSelectors(): void {
    void this.updateComplete.then(() => {
      const floor = this.renderRoot.querySelector<HTMLSelectElement>("select[name=map-floor]");
      if (floor) floor.value = this.state.selection.floorId;
    });
  }

  readonly #dismissDialog = (): void => {
    const launcher = this.#dialogReturn(this.state);
    this.#intent({ type: "dismiss-top-layer" });
    if (launcher) requestAnimationFrame(() => launcher.focus({ preventScroll: true }));
  };

  readonly #dispatchAction = (action: string | ResetCadenceAction | DeleteSharedCadenceAction | QueueChangeAction | AcknowledgeQueueUncertainAction, settled?: SaveSettled): void => {
    this.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
      detail: typeof action === "string" ? { id: action, settled } : action,
      bubbles: true,
      composed: true,
    }));
  };

  // Every dialog but Discard changes? comes from the views, which confirm it.
  #confirmDialog(presentation: DialogPresentation): void {
    if (presentation.action === "discard") this.#discardAndContinue();
    else this.#views().value?.confirmDialog(this.state, presentation.action, this.#intent, (action) => this.#dispatchAction(action));
  }

  // ---- Bottom sheet -------------------------------------------------------

  // ---- App bar ------------------------------------------------------------

  readonly #toggleNavigation = (): void => {
    this.dispatchEvent(new CustomEvent("hass-toggle-menu", {
      bubbles: true,
      composed: true,
    }));
  };

  readonly #toggleWorkspace = (event: Event): void => {
    this.#workspaceLauncher = event.currentTarget as HTMLElement;
    if (this.state.fullMap) {
      this.#intent({ type: "exit-full-map" });
      return;
    }
    this.#intent({ type: "enter-full-map" });
    // The root, not .app: its dialogs and toasts are .app's siblings.
    Promise.resolve(this.renderRoot.querySelector<HTMLElement>(".root")?.requestFullscreen?.()).catch(() => undefined);
  };

  readonly #exitFullMap = (): void => {
    this.#intent({ type: "exit-full-map" });
  };

  // A tab opens its space where it was left (spaces.ts spacePlace); a draft asks first.
  readonly #openSpace = (space: Space, launcher: EventTarget | null): void => {
    this.#resume = null;
    this.#homeSurface.clearLauncher();
    const intent: WorkspaceIntent = { type: "open-space", space };
    this.#tabbed = launcher instanceof HTMLElement && spaceTarget(this.state, intent) !== this.state.workflow
      && !needsDraftConfirmation(this.state, intent) ? launcher : null;
    this.#leave(intent, launcher);
  };

  // The robot's name opens its settings, which belong to the space shown
  // and leave Full map as they open (state.ts open-robot-settings).
  readonly #openRobot = (event: Event): void => {
    this.#resume = null;
    this.#homeSurface.clearLauncher();
    this.#leave({ type: "open-robot-settings" }, event.currentTarget);
  };

  // The rail "?" toggles; Escape in the canvas while help shows closes.
  readonly #mapHelp = (event: Event): void => {
    if (this._helpOpen) this.#closeHelp(true);
    else this.#openHelp(event.composedPath()[0] as HTMLElement);
  };

  // Help owns its small lazy chunk, so opening it never loads workflow views.
  #openHelp(launcher: HTMLElement | null): void {
    this.#helpLauncher = launcher;
    this.#helpReturnsFull = !this.state.fullMap && this.#sheet.sheet()?.dataset.detent === "full";
    if (this.#helpReturnsFull) this.#sheet.setDetent("peek");
    this.#mapHelpView.request();
    this._helpOpen = true;
  }

  #closeHelp(restoreFocus: boolean): void {
    this._helpOpen = false;
    if (restoreFocus && this.#helpReturnsFull && this.#sheet.detent === "peek") this.#sheet.setDetent("full");
    this.#helpReturnsFull = false;
    if (restoreFocus) this.#helpLauncher?.focus();
  }

  // Only the views send intents through here (dialog-copy.ts dialogLauncher).
  // A map tap in Rooms is announced once the host has handled the
  // intent and handed back the state (a task later, after its render): a
  // refused one repeats the reason on screen (the state is the same), an
  // accepted one names the change. The list's own controls speak for
  // themselves. This relies on the host dispatching the intent to its store
  // synchronously in its listener and setting `state` in its own render (a
  // microtask), so a macrotask always sees the handed-back state.
  readonly #mapIntent = (event: Event): void => {
    const intent = (event as CustomEvent<WorkspaceIntent>).detail;
    const before = this.state;
    if (intent?.type !== "toggle-room") return;
    // A room picked on the map leaves the sheet at half, so the map stays in view.
    if ((this.#sheet.narrow ?? before.narrowHint) && !this.#sheet.compact && this.#sheet.detent === "full") this.#sheet.setDetent("half");
    if (before.workflow !== "rooms") return;
    setTimeout(() => {
      const text = this.#home.value?.roomTapAnnouncement(this.#t, before, this.state, intent.roomId);
      if (text) this.#announce("_polite", text);
    });
  };

  #spaceIntent(event: Event): void {
    const intent = (event as CustomEvent<WorkspaceIntent>).detail;
    if (intent?.type === "inspect-trail-point") {
      event.stopPropagation();
      this.#intent(intent);
      return;
    }
    this.#captureDialogLauncher(event);
  }

  #captureDialogLauncher(event: Event): void {
    const launcher = this.#views().value?.dialogLauncher(event, this.state, this.#intent);
    if (launcher) this.#dialogLauncher = launcher;
  }

  // Focus after a dialog: its launcher, else where the views say (a schedule
  // Reset's room), else the dialog's launcher found again.
  #dialogReturn(state: WorkspaceState): HTMLElement | null {
    if (!state.dialog) return null;
    return this.#dialogLauncher?.isConnected && this.#dialogLauncher.hasAttribute("data-dialog-launcher")
      ? this.#dialogLauncher
      : this.#views(state).value?.dialogReturnTarget(state, this.renderRoot) ?? this.#dialogLauncherFor(state.dialog);
  }

  #dialogLauncherFor(dialog: NonNullable<WorkspaceState["dialog"]>): HTMLElement | null {
    if (dialog === "confirmDeletePlan") {
      const tools = this.renderRoot.querySelector<HTMLElement>(PLAN_TOOLS_TAG);
      const launcher = tools?.shadowRoot?.querySelector<HTMLElement>(`[data-dialog-launcher="${dialog}"]`);
      if (launcher) return launcher;
    }
    const workflow = this.renderRoot.querySelector<HTMLElement>(SPACE_TAGS[chunkOf(this.state)]);
    return workflow?.shadowRoot?.querySelector<HTMLElement>(
      `[data-dialog-launcher="${dialog}"]`,
    ) ?? null;
  }

  readonly #keyboard = (event: KeyboardEvent): void => {
    if (isNativeSelectControl(event)) return;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (this._helpOpen) {
      this.#closeHelp(true);
      return;
    }
    this.#cancelTopLayer();
  };

  // Escape and the dialog's own cancel event end here, so the reducer keeps
  // the draft rules; the native close is always prevented.
  readonly #cancelTopLayer = (): void => {
    if (this.state.dialog === "discardDraft") this.#keepDraft();
    else this.#intent({ type: "dismiss-top-layer" });
  };

  // A native close that skipped cancel (Chrome limits repeated cancel
  // prevention; Android Back closes the dialog itself) still goes through the
  // reducer. Removing the element does not fire close, so this never doubles
  // a dismissal. A dialog the reducer keeps (a save in flight) is reopened by
  // the next updated().
  readonly #dialogClosed = (): void => {
    if (!this.state.dialog) return;
    this.#cancelTopLayer();
    this.requestUpdate();
  };

  readonly #skipToMap = (): void => {
    const canvas = this.renderRoot.querySelector<HTMLElement>(MAP_CANVAS_TAG);
    const root = canvas?.shadowRoot?.querySelector<HTMLElement>(".map-root");
    (root ?? canvas)?.focus();
  };

  readonly #skipToWorkspace = (): void => {
    if (this.#sheet.detent === "peek" && this.#sheet.sheet()) this.#sheet.setDetent(this.#sheet.compact ? "full" : "half");
    void this.updateComplete.then(() => this.#focusPanel());
  };

  // ---- Templates ----------------------------------------------------------

  protected override render() {
    if (this.state.dialog && this.#dialogView.status === "idle") void this.#dialogView.request();
    const workspaceView = new ShellWorkspaceView({
      state: this.state, dates: this.dates, t: this.#t, localize: this.localize,
      home: this.#home, plans: this.#plans, shared: (state) => this.#shared(state),
      intent: this.#intent, action: (action) => this.#action(action), leave: (intent, launcher) => this.#leave(intent, launcher),
      entry: (state) => this.#homeSurface.entry(state), tools: (workflow) => this.#tools(workflow),
      workflowStatusCopy: (workflow) => this.#workflowStatusCopy(workflow), retry: this.#retry,
      dispatchAction: this.#dispatchAction, closeNotice: this.#closeNotice,
      spaceIntent: (event) => this.#spaceIntent(event), backend: this.backend, renderRoot: this.renderRoot as ShadowRoot,
    });
    this.#workspaceView = workspaceView;
    return renderShell({
      state: this.state, pinRun: this.#pinRun, sheet: this.#sheet, localize: this.localize, dates: this.dates, scheme: this.scheme,
      helpOpen: this._helpOpen, helpReturnsFull: this.#helpReturnsFull, polite: this._polite, alert: this._alert, toast: this._toast,
      liveInDialog: this.#liveInDialog, dialogSave: this.#dialogSave, drawOverlayStatus: this.#drawOverlayStatus, outline: this.#outline,
      drawTools: this.#drawTools, plans: this.#plans, home: this.#home, candidates: this.#candidates, mapHelpView: this.#mapHelpView,
      dialogView: this.#dialogView,
      views: (state) => this.#views(state), shared: (state) => this.#shared(state), t: this.#t, intent: this.#intent, dispatchAction: this.#dispatchAction,
      workspaceView,
      keyboard: this.#keyboard, skipToMap: this.#skipToMap, skipToWorkspace: this.#skipToWorkspace, toggleNavigation: this.#toggleNavigation,
      toggleWorkspace: this.#toggleWorkspace, openRobot: this.#openRobot, openSpace: this.#openSpace, mapIntent: this.#mapIntent, mapHelp: this.#mapHelp,
      drawOverlayStatusChanged: this.#drawOverlayStatusChanged, retry: this.#retry, exitFullMap: this.#exitFullMap, closeHelp: (restore) => this.#closeHelp(restore),
      closeToast: this.#closeToast, holdToast: this.#holdToast, releaseToast: this.#releaseToast, cancelTopLayer: this.#cancelTopLayer,
      dialogClosed: this.#dialogClosed, keepDraft: this.#keepDraft, dismissDialog: this.#dismissDialog, confirmDialog: (presentation) => this.#confirmDialog(presentation),
      dialogSaveSettled: this.#dialogSaveSettled, onDialogSave: (token) => { this.#dialogSave = token; },
      tools: (workflow) => this.#tools(workflow), workflowStatusCopy: (workflow) => this.#workflowStatusCopy(workflow),
      requestUpdate: () => this.requestUpdate(),
    });
  }
}

if (!customElements.get(SHELL_TAG)) {
  customElements.define(SHELL_TAG, MaticMapShellV4);
}
