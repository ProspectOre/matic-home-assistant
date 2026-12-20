import { SheetController } from "./sheet-controller";
import { LitElement, adoptStyles, nothing } from "lit";
import { shellStyles } from "./shell-styles";
import { html, unsafeStatic } from "lit/static-html.js";
import type { CSSResult, PropertyValues } from "lit";

import type {
  DateFormat,
  RepeatCleanAction,
  AcknowledgeQueueUncertainAction,
  DeleteSharedCadenceAction,
  Localize,
  NoticePlaceholders,
  NoticeTone,
  NoButtonAction,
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
  PRECISION_CONTROLS_TAG,
  SHELL_TAG,
  SPACE_TAGS,
} from "./element-tags";

import { LazyChunk, chunkStatus, reloadInto, takeResume, type ChunkStatus, type ChunkStatusCopy } from "./lazy-chunk";
import type { MaticBackend } from "./backend";
import { isNativeSelectControl } from "./gesture-controller";
import { RovingFocusController } from "./roving-focus";
import { opaque, readColors, resolveFill, resolveTone, rgba, watchTheme, type Channel } from "./theme-probe";
import {
  icon,
  iconBack,
  iconChevronDown,
  iconClose,
  iconDiagnostics,
  iconSettings,
  iconNoticeError,
  iconNoticeSuccess,
  iconNoticeWarning,
  iconExitFullMap,
  iconFullMap,
} from "./icons";
import {
  WORKSPACE_ACTION_EVENT,
  WORKSPACE_INTENT_EVENT,
  type MaticMapCanvasV4,
} from "./map-canvas";
import { deepActiveElement, isVisible } from "./shell-focus";
import "./map-canvas";
import { translate } from "./localize";
import { homeOffersRooms, renderHomeRoot } from "./home-root";
import type { RendererModuleStatus } from "./renderer-controller";

import { leavePlanEditor, needsDraftConfirmation } from "./draft-navigation";
import { activeSpace, parentOf, spaceOf, spaceTarget, type Space } from "./spaces";
import { spaceTabs } from "./space-tabs";
import {
  hasStoppableWork,
  initialWorkspaceState,
  isSelectedRobotUnavailable,
  selectGoToRoomAction,
  selectGlobalPrimaryAction,
} from "./state";
import type { DialogPresentation } from "./dialog-copy";
import type { DialogViewHost } from "./dialog-view";
import { unconfirmed } from "./robot-motion-controller";
import { queueHasAreas, homeState, homeWorkflowCopy, mapOffsets, readyPlans, robotName, shouldToast, spacesClosed, statusCopy } from "./shell-presentation";
import { nowBar, selectNowActions, type NowActionId } from "./now-bar";

type SpaceModule = typeof import("./space-shell");

const mapCanvasTag = unsafeStatic(MAP_CANVAS_TAG);
const precisionControlsTag = unsafeStatic(PRECISION_CONTROLS_TAG);
// The open workflow's chunk and element: its space's, or robot settings' from any space.
const chunkOf = (state: WorkspaceState): Space | "robot" => state.workflow === "robot" ? "robot" : spaceOf(state.workflow, state);

// The notice rule: glyph per tone, and how long each toast stays.
const NOTICE_ICONS: Readonly<Record<NoticeTone, string>> = {
  info: iconDiagnostics,
  success: iconNoticeSuccess,
  warning: iconNoticeWarning,
  error: iconNoticeError,
};
const TOAST_MS: Readonly<Record<NoticeTone, number>> = { info: 6000, success: 4000, warning: 6000, error: 10000 };

export class MaticMapShellV4 extends LitElement {
  static override properties = {
    state: { attribute: false },
    backend: { attribute: false },
    drawer: { attribute: false },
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

  readonly #dialogView = new LazyChunk(this, () => this.#adopt(import("./dialog-view"), (module) => [module.dialogStyles]));

  state: WorkspaceState = initialWorkspaceState();
  backend: MaticBackend | null = null;
  drawer = false;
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
  readonly #dialogHost: DialogViewHost = {
    t: this.#t,
    cancel: () => this.#cancelTopLayer(),
    closed: () => this.#dialogClosed(),
    keepDraft: () => this.#keepDraft(),
    dismiss: () => this.#dismissDialog(),
    saveStarted: (token) => {
      this.#dialogSave = token;
      this.requestUpdate();
    },
    dispatchAction: (id, settled) => this.#dispatchAction(id, settled),
    saveSettled: (token, saved) => this.#dialogSaveSettled(token, saved),
    confirm: (dialog) => this.#confirmDialog(dialog),
  };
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
  #dialogAnnouncements = new Set<"_polite" | "_alert">();
  // Whether the live regions are in the dialog. A region that moves is inserted
  // empty, so an old message is never read again; a message still in #announced
  // (made in the moving update) is set once the region is connected.
  #liveInDialog = false;
  protected _toast: WorkspaceNotice | null = null;
  #queuePanel: InstanceType<typeof import("./home-space").LiveQueuePanel> | null = null;
  // A chunk loads when the first view that needs it opens: a space's with its
  // first workflow (Home's with a shortcut or a queue too), the outline editor
  // with Draw. The shell builds the editor and hands it to the canvas, so the
  // sheet is the one place a failure of either, building included, is said.
  readonly #floorPicker = new LazyChunk(this, () => this.#adopt(import("./floor-switcher"), (module) => this.#selectStyles(module.selectControls)));
  readonly #home = new LazyChunk(this, () => this.#space(import("./home-space")));
  readonly #homeExtras = new LazyChunk(this, () => this.#adopt(import("./home-clean-history"), (module) => [module.cleanBarStyles]));
  readonly #plans = new LazyChunk(this, () => this.#space(import("./plans-space")));
  readonly #activity = new LazyChunk(this, () => this.#space(import("./activity-space")));
  readonly #robot = new LazyChunk(this, () => this.#space(import("./robot-settings")));
  readonly #candidates = new LazyChunk(this, () => this.#adopt(import("./room-candidates"), (module) => [module.roomCandidateStyles]));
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
  // What Discard goes on to: the intent that asked, or Try again's reload.
  #pendingNavigation: WorkspaceIntent | "reload" | null = null;
  #reloadWorkflow: Workflow | null = null;
  // The save Discard changes? started; only that save's own answer settles it.
  #dialogSave: object | null = null;
  // Where a saved dialog goes once the dialog has closed: two dismissals in
  // one task would race the browser history traversal the first one starts.
  #afterDialog: WorkspaceIntent | "reload" | null = null;
  // Whether Home offered Choose rooms, enabled, at its last render.
  #roomsOffered = false;
  /** The home launcher last pressed; it takes focus back when its workflow closes. */
  #homeLauncher: string | null = null;
  // A plan shortcut's run, until it starts (then home) or its view is left.
  // Home stays on screen meanwhile (owner, 2026-10-14): Run plan needs the
  // plan's Run view in the store (effects.ts run-plan), never on screen.
  #pinRun: string | null = null;
  #shortcutList: InstanceType<typeof import("./home-space").HomeShortcutList> | null = null;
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
    ({ home: this.#home, plans: this.#plans, photos: this.#activity, activity: this.#activity, robot: this.#robot })[chunkOf(state)];
  // Shared space code (space-shell.ts): the open space's, or any loaded one's, so Home keeps a visited space's lines.
  readonly #shared = (state = this.state): SpaceModule | undefined => this.#views(state).value ?? [this.#home, this.#plans, this.#activity, this.#robot].find((chunk) => chunk.value)?.value;

  // A lazy module's rules join those already adopted, which stay: a space
  // loaded after a dialog keeps the dialog's rules.
  async #adopt<T>(loading: Promise<T>, styles: (module: T) => CSSResult[]): Promise<T> {
    const module = await loading;
    const root = this.renderRoot as ShadowRoot;
    adoptStyles(root, [...root.adoptedStyleSheets, ...styles(module)]);
    return module;
  }

  // The first space brings the workflow, form and list rules (Home's queue
  // controls are a group of rows). The independent Map options module
  // renders its own menu and shared switch rules.
  #selectStyled = false;

  #selectStyles(styles: CSSResult): CSSResult[] {
    if (this.#selectStyled) return [];
    this.#selectStyled = true;
    return [styles];
  }

  #space<T extends SpaceModule>(loading: Promise<T>): Promise<T> {
    return this.#adopt(loading, (space) => {
      if (this.#workflowStyled) return [];
      this.#workflowStyled = true;
      return [...this.#selectStyles(space.selectControls), space.shellWorkflowStyles, space.formControls, space.listStyles];
    });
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
    this.#photoDraftOwner = {};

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
  #announce(region: "_polite" | "_alert", text: string, current?: () => boolean): void {
    if (current && !current()) return;
    if (this.#announced.has(region)) {
      void this.updateComplete.then(() => this.#announce(region, text, current));
      return;
    }
    this.#announced.add(region);
    if (this.state.dialog && !this.#liveInDialog) this.#dialogAnnouncements.add(region);
    const repeat = this[region] === text;
    this[region] = repeat ? "" : text;
    // Read after the write, so this is the render that shows it.
    void this.updateComplete.then(() => {
      this.#announced.delete(region);
      if (repeat && !this[region]) this.#announce(region, text, current);
    });
  }

  #photoDraftOwner = {};

  // A status title change, then each new notice object (never a re-render or
  // a language swap), is announced once; a new notice also restarts the toast.
  // Clearing a notice announces nothing.
  protected override willUpdate(changed: PropertyValues<this>): void {
    // The control holding focus before this render. If the render removes or
    // hides it (Stop on its "No button" row, a closed notice or toast),
    // updated() hands focus to the heading rather than let it fall to the
    // page.
    this.#sheet.captureFocus();
    if (changed.has("backend")) this.#photoDraftOwner = {};
    if (!changed.has("state")) return;
    // Home Assistant flips its narrow hint as the panel resizes, but the
    // ResizeObserver can report frames later. Measure now so this render
    // never lays out from the old size and moves a control under a key press.
    const previous = changed.get("state") as WorkspaceState | undefined;
    // The lazy Activity module owns the photo draft's scope. Before it loads,
    // no Photos editor can hold a draft.
    if (previous && this.#activity.value) {
      this.#photoDraftOwner = this.#activity.value.updatePhotoDraftScope(previous, this.state, this.#photoDraftOwner);
    }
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
    if (next?.tone !== "error") this._alert = "";
    // A workflow change clears a success notice from the slot, but a toast
    // already showing it finishes its timer.
    if (!next && previous?.notice?.tone === "success" && previous.workflow !== this.state.workflow) return;
    this.#hideToast();
    if (!next) return;
    this._toast = next;
    this.#toastRemaining = TOAST_MS[next.tone];
    this.#announce(next.tone === "error" ? "_alert" : "_polite", this.#t(next.key, next.fallback, next.placeholders), () => this.state.notice === next);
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
  #noticeBody(notice: WorkspaceNotice, close: () => void, label: string) {
    return html`${icon(NOTICE_ICONS[notice.tone])}<span class="notice-text">${this.#t(notice.key, notice.fallback, notice.placeholders)}</span><button
      class="ms-btn ms-btn--icon"
      type="button"
      aria-label=${label}
      @click=${close}
    >${icon(iconClose)}</button>`;
  }

  protected override updated(changed: PropertyValues<this>): void {
    this.#plans.value?.trackDraft(this);
    this.#focusRoomCandidates();
    // The dialog chunk has installed its styles before showModal makes it visible.
    const modal = this.renderRoot.querySelector("dialog");
    if (modal && !modal.open) modal.showModal();
    const liveInDialog = Boolean(modal?.open);
    if (liveInDialog !== this.#liveInDialog) {
      this.#liveInDialog = liveInDialog;
      for (const region of ["_polite", "_alert"] as const) {
        if (!this.#announced.has(region) && !this.#dialogAnnouncements.has(region)) this[region] = "";
      }
      this.requestUpdate();
    }
    // The new region is connected now, or the opening was canceled.
    if (liveInDialog || !this.state.dialog || this.#dialogView.status === "failed") this.#dialogAnnouncements.clear();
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
      if (previous?.command === "starting" && this.#homeLauncher && this.shadowRoot?.activeElement?.id === "workspace-title" && this.state.command !== "starting")
        void this.updateComplete.then(() => this.#focusHomeLauncher());
      if (previous?.precisionOpen && !this.state.precisionOpen) {
        this.#brushLauncher()?.focus();
      }
      if (this._helpOpen && previous && (previous.workflow !== this.state.workflow || previous.fullMap !== this.state.fullMap)) {
        this.#closeHelp(false);
      }
      if (previous && previous.fullMap !== this.state.fullMap) {
        if (!this.state.fullMap && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
        // Safari doesn't focus a tapped button. Keep Escape in the shell unless
        // another workflow opened and owns focus (settings or a run).
        if (this.state.fullMap || previous.workflow === this.state.workflow) {
          void this.updateComplete.then(() => requestAnimationFrame(() => {
            const target = this.renderRoot.querySelector<HTMLElement>(".workspace-toggle")
              ?? this.renderRoot.querySelector<HTMLElement>(".robot-name")
              ?? this.renderRoot.querySelector<HTMLElement>(".skip-link");
            target?.focus({ preventScroll: true });
          }));
        }
      }
      if (!previous?.dialog && this.state.dialog) {
        this.#afterDialog = null;
        if (this.state.dialog === "discardDraft" && !this.#pendingNavigation && previous) {
          // Browser Back opens this dialog in the history controller, outside
          // #intent. Capture the view Back was leaving before a save changes it.
          if (previous.workflow === "plan") {
            this.#pendingNavigation = leavePlanEditor(previous);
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
        this.#announce("_polite", this.#workflowCopy(this.state).title);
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
          if (state.workflow === "none") return this.#focusHomeLauncher();
          const root = state.workflow === "plans" || state.workflow === "runs";
          if (!root && previous.workflow !== "plan" && previous.workflow !== "draw" && previous.workflow !== "areaReview") return this.#focusPanel();
          // WebKit drops focus when the editor disappears. Keep Escape in
          // the panel until the destination control is ready.
          if (!this.shadowRoot?.activeElement) this.#focusPanel();
          requestAnimationFrame(() => {
            const focus = state.workflow === "runs" ? this.#activity.value?.focusActivityTarget : this.#plans.value?.focusPlanTarget;
            if (!focus?.(previous, state, this.renderRoot, isVisible)) this.#focusPanel();
          });
        });
      }
    }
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
    this.#homeLauncher = null;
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
    if (workflow === "rooms" ? !this.#roomsOffered : spacesClosed(this.state) || (workflow === "photos" && !this.backend)) return;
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
  readonly #retry = (event: Event, resumeWorkflow: Workflow = this.state.workflow): void => {
    if (!needsDraftConfirmation(this.state, { type: "open-workflow", workflow: "none" })) {
      reloadInto(resumeWorkflow);
      return;
    }
    this.#dialogLauncher = event.currentTarget as HTMLElement;
    this.#pendingNavigation = "reload";
    this.#reloadWorkflow = resumeWorkflow;
    this.#intent({ type: "open-dialog", dialog: "discardDraft" });
  };

  readonly #retryRoomSelection = (event: Event): void => this.#retry(event, "rooms");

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
    return this.#shared()?.workflowStatusCopy(workflow, this.#drawOverlayStatus);
  }

  #discardAndContinue(): void {
    const pending = this.#pendingNavigation;
    this.#pendingNavigation = null;
    if (pending === "reload") {
      reloadInto(this.#reloadWorkflow ?? this.state.workflow);
      this.#reloadWorkflow = null;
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
  #dialogSaveSettled(token: object, saved: boolean): void {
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
  }

  #continue(next: WorkspaceIntent | "reload" | null): void {
    if (next === "reload") {
      reloadInto(this.#reloadWorkflow ?? this.state.workflow);
      this.#reloadWorkflow = null;
    }
    // The draft this shell holds may still read dirty for a render, so the
    // intent skips the confirmation the saved draft no longer needs.
    else if (next) this.#emit(next);
  }

  #keepDraft(): void {
    // A save from the dialog is in flight; it closes the dialog itself.
    if (this.state.command === "pending" || this.#dialogSave) return;
    this.#pendingNavigation = null;
    this.#reloadWorkflow = null;
    this.#dismissDialog();
    this.#restoreSelectors();
  }

  #restoreSelectors(): void {
    void this.updateComplete.then(() => {
      const floor = this.renderRoot.querySelector<HTMLSelectElement>("select[name=map-floor]");
      if (floor) floor.value = this.state.selection.floorId;
    });
  }

  #dismissDialog(): void {
    const launcher = this.#dialogReturn(this.state);
    this.#intent({ type: "dismiss-top-layer" });
    if (launcher) requestAnimationFrame(() => launcher.focus({ preventScroll: true }));
  }

  #dispatchAction(action: string | ResetCadenceAction | DeleteSharedCadenceAction | QueueChangeAction | AcknowledgeQueueUncertainAction | RepeatCleanAction, settled?: SaveSettled): void {
    this.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
      detail: typeof action === "string" ? { id: action, settled } : action,
      bubbles: true,
      composed: true,
    }));
  }

  // Every dialog but Discard changes? comes from the views, which confirm it.
  #confirmDialog(presentation: DialogPresentation): void {
    if (presentation.action === "discard") this.#discardAndContinue();
    else this.#views().value?.confirmDialog(this.state, presentation.action, this.#intent, (action) => this.#dispatchAction(action));
  }

  // ---- Bottom sheet -------------------------------------------------------

  // ---- App bar ------------------------------------------------------------

  #toggleWorkspace(): void {
    if (this.state.fullMap) {
      this.#intent({ type: "exit-full-map" });
      return;
    }
    this.#intent({ type: "enter-full-map" });
    // The root, not .app: its dialogs and toasts are .app's siblings.
    Promise.resolve(this.renderRoot.querySelector<HTMLElement>(".root")?.requestFullscreen?.()).catch(() => undefined);
  }

  readonly #exitFullMap = (): void => {
    this.#intent({ type: "exit-full-map" });
  };

  // A tab opens its space where it was left (spaces.ts spacePlace); a draft asks first.
  readonly #openSpace = (space: Space, launcher: EventTarget | null): void => {
    this.#resume = null;
    this.#homeLauncher = null;
    const intent: WorkspaceIntent = { type: "open-space", space };
    this.#tabbed = launcher instanceof HTMLElement && spaceTarget(this.state, intent) !== this.state.workflow
      && !needsDraftConfirmation(this.state, intent) ? launcher : null;
    this.#leave(intent, launcher);
  };

  // The robot's name opens its settings, which belong to the space shown
  // and leave Full map as they open (state.ts open-robot-settings).
  readonly #openRobot = (event: Event): void => {
    this.#resume = null;
    this.#homeLauncher = null;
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

  #captureDialogLauncher(event: Event): void {
    const launcher = this.#views().value?.dialogLauncher(event, this.state, this.#intent);
    if (launcher) this.#dialogLauncher = launcher;
  }

  #spaceIntent(event: Event): void {
    const intent = (event as CustomEvent<WorkspaceIntent>).detail;
    if (intent?.type === "inspect-trail-point") {
      event.stopPropagation();
      this.#intent(intent);
      return;
    }
    this.#captureDialogLauncher(event);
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
    if (dialog === "confirmDeletePlan" || dialog === "confirmDeleteArea") {
      const tools = this.renderRoot.querySelector<HTMLElement>(PLAN_TOOLS_TAG);
      const launcher = tools?.shadowRoot?.querySelector<HTMLElement>(`[data-dialog-launcher="${dialog}"]`);
      if (launcher) return launcher;
    }
    const workflow = this.renderRoot.querySelector<HTMLElement>(SPACE_TAGS[chunkOf(this.state)]);
    return workflow?.shadowRoot?.querySelector<HTMLElement>(
      `[data-dialog-launcher="${dialog}"]`,
    ) ?? null;
  }

  #keyboard(event: KeyboardEvent): void {
    if (isNativeSelectControl(event)) return;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (this._helpOpen) {
      this.#closeHelp(true);
      return;
    }
    this.#cancelTopLayer();
  }

  // Escape and the dialog's own cancel event end here, so the reducer keeps
  // the draft rules; the native close is always prevented.
  #cancelTopLayer(): void {
    if (this.state.dialog === "discardDraft") this.#keepDraft();
    else this.#intent({ type: "dismiss-top-layer" });
  }

  // A native close that skipped cancel (Chrome limits repeated cancel
  // prevention; Android Back closes the dialog itself) still goes through the
  // reducer. Removing the element does not fire close, so this never doubles
  // a dismissal. A dialog the reducer keeps (a save in flight) is reopened by
  // the next updated().
  #dialogClosed(): void {
    if (!this.state.dialog) return;
    this.#cancelTopLayer();
    this.requestUpdate();
  }

  #skipToMap(): void {
    const canvas = this.renderRoot.querySelector<HTMLElement>(MAP_CANVAS_TAG);
    const root = canvas?.shadowRoot?.querySelector<HTMLElement>(".map-root");
    (root ?? canvas)?.focus();
  }

  #skipToWorkspace(): void {
    if (this.#sheet.detent === "peek" && this.#sheet.sheet()) this.#sheet.setDetent(this.#sheet.compact ? "full" : "half");
    void this.updateComplete.then(() => this.#focusPanel());
  }

  // ---- Templates ----------------------------------------------------------

  #actionButton(action: PrimaryAction | NoButtonAction, classes: string, reasonId: string) {
    if (!("label" in action)) return nothing;
    const label = action.labelKey ? this.#t(action.labelKey, action.label, action.labelPlaceholders) : action.label;
    const reason = !action.enabled && action.reason
      ? (action.reasonKey
        ? this.#shared()?.actionReason(this.#t, action, reasonId === "primary-reason", this.#intent)
          ?? this.#t(action.reasonKey, action.reason, action.reasonPlaceholders)
        : action.reason)
      : null;
    // A link primary opens its page itself.
    if (action.kind === "link") return html`<a class=${classes} href=${action.href ?? "#"}>${label}</a>`;
    return html`
      <button
        class=${classes}
        type="button"
        aria-disabled=${action.enabled ? nothing : "true"}
        aria-describedby=${reason ? reasonId : nothing}
        aria-busy=${action.id === "recheck-status" && this.state.rechecking ? "true" : nothing}
        data-redraw=${action.id === "redraw" ? "" : nothing}
        aria-label=${action.id === "run-plan" ? this.#t("v4_action_run_plan_named", "Run plan {plan}", { plan: this.state.planDraft.name }) : nothing}
        @click=${() => this.#action(action)}
      >${label}</button>
      ${reason ? html`<p class="action-reason" id=${reasonId}>${reason}</p>` : nothing}
    `;
  }


  #actionBar(state: WorkspaceState, primary: PrimaryAction | NoButtonAction | null, secondary: PrimaryAction | null, tertiary: PrimaryAction | null) {
    // The rooms in run order, then the dock.
    const summary = primary?.enabled && state.workflow === "rooms" && state.selection.roomIds.length > 1 && primary.id === "clean-rooms"
      ? this.#home.value?.roomsSummary(this.#t, state) ?? ""
      : "";
    const editing = state.workflow === "plan" && state.planView === "edit";
    // Draw pairs Cancel with its primary too.
    const drawing = state.workflow === "draw" && !secondary;
    // The area review pairs Redraw, first, with its primary.
    const reviewing = secondary?.id === "redraw";
    // No bar when it would be empty: idle home has none.
    if (!summary && !editing && !drawing && !(primary && "label" in primary) && !secondary && !tertiary) return nothing;
    const leave = (intent: WorkspaceIntent, launcher: EventTarget | null) => this.#leave(intent, launcher);
    const second = secondary ? this.#actionButton(secondary, "ms-btn ms-btn--block ms-btn--lg ms-btn--secondary", "secondary-reason") : nothing;
    return html`
      <div class=${editing || drawing || reviewing ? "action-bar paired" : "action-bar"}>
        ${summary ? html`<p class="action-summary">${summary}</p>` : nothing}
        ${editing ? this.#plans.value?.planCancel(state, primary, this.#t, leave) : drawing ? this.#plans.value?.drawCancel(state, this.#t, leave) : nothing}
        ${reviewing ? second : nothing}
        ${primary ? this.#actionButton(primary, "ms-btn ms-btn--block ms-btn--lg ms-btn--primary", "primary-reason") : nothing}
        ${reviewing ? nothing : second}
        ${tertiary ? this.#actionButton(tertiary, "ms-btn ms-btn--block ms-btn--lg ms-btn--secondary", "tertiary-reason") : nothing}
      </div>
    `;
  }

  // A Home launcher's tap; the press records which launcher takes focus back.
  #launch(workflow: Workflow, disabled = false): () => void {
    return () => {
      if (disabled) return;
      this.#workflow(workflow);
      this.#homeLauncher = workflow;
    };
  }

  // Back on home: the launcher that opened the workflow, if it is still shown,
  // else the heading.
  #focusHomeLauncher(): void {
    const key = this.#homeLauncher;
    if (this.state.command !== "starting") this.#homeLauncher = null;
    const target = key ? this.renderRoot.querySelector<HTMLElement>(`[data-launcher="${CSS.escape(key)}"]`) : null;
    if (isVisible(target)) target.focus({ preventScroll: true });
    else this.#focusPanel();
  }

  #floorSwitcher(state: WorkspaceState) {
    const floors = state.resources.history.value?.floors;
    if (!floors || floors.length <= 1) return nothing;
    this.#floorPicker.request();
    if (this.#floorPicker.status === "failed") {
      return html`<div slot="floor">${chunkStatus("failed", this.localize, this.#retry, {
        failed: { key: "v4_floor_picker_load_failed", fallback: "Couldn’t load the floor picker." },
      })}</div>`;
    }
    return this.#floorPicker.value?.floorSwitcher(state.selection.floorId, floors, this.#t,
      (floorId) => this.#intent({ type: "set-floor", floorId })) ?? nothing;
  }

  // While the robot cleans, any room of the floor, or a custom area of a plan
  // run, can be skipped, moved next or cleaned again (docs/queue-changes.md).
  // The integration refuses a change the run can't take, and the notice says why.
  #queueControls(state: WorkspaceState) {
    const rooms = readyPlans(state)?.rooms ?? [];
    const plansReady = state.resources.plans.status === "ready";
    const activeArea = state.smartStop?.kind === "area" || state.lastRun?.target?.kind === "area";
    if (state.activity !== "cleaning") this.#queuePanel = null;
    if (state.activity !== "cleaning" || (!activeArea && (state.smartStop || (plansReady && rooms.length === 0 && !queueHasAreas(state))))) {
      return nothing;
    }
    if (!state.optionalUiReady) {
      return state.host.administrator && state.host.connected && state.pageActive
        ? this.#queueLoading() : nothing;
    }
    if (!state.map.available && state.resources.plans.status !== "error") return this.#queueHeld();
    const home = this.#home.value;
    if (home) {
      if (plansReady && state.queueControllerStatus !== "ready") {
        if (state.queueControllerStatus === "error") return this.#queueLoading(chunkStatus("failed", this.localize, this.#retry));
        if (state.queueControllerStatus === "loading") return this.#queueLoading();
        return this.#queueHeld();
      }
      this.#queuePanel ??= new home.LiveQueuePanel(() => this.requestUpdate());
      return this.#queuePanel.render({
        state, localize: this.localize, dates: this.dates, currentState: () => this.state,
        dispatch: (action) => this.#dispatchAction(action),
        retry: (event) => state.map.available && state.resources.plans.problem !== "plan-module-unavailable"
          ? this.#intent({ type: "reload-plans" }) : this.#retry(event),
      });
    }
    if (this.#home.status === "failed") {
      return chunkStatus(this.#home.status, this.localize, this.#retry);
    }
    if (this.#home.status === "idle") this.#home.request();
    return this.#queueLoading();
  }

  #queueLoading(status: unknown = chunkStatus("loading", this.localize, this.#retry)) {
    return html`<section class="queue" aria-labelledby="queue-heading">
      <h3 class="ms-section-heading" id="queue-heading">${this.#t("v4_queue_list", "This clean's queue")}</h3>
      ${status}
    </section>`;
  }

  #queueHeld() {
    return this.#queueLoading(html`<p class="loading" role="status">${this.#t("v4_queue_catalog_held", "Queue changes are unavailable until the current map and room list are ready.")}</p>`);
  }

  // Home's root (home-root.ts); it records whether Home offers Choose rooms
  // for a reload's resume.
  #entry(state: WorkspaceState) {
    this.#roomsOffered = homeOffersRooms(state);
    return renderHomeRoot({
      state,
      t: this.#t,
      dates: this.dates,
      dispatchAction: (id) => this.#dispatchAction(id),
      launch: (workflow, held) => this.#launch(workflow, held),
      openRobot: this.#openRobot,
      shortcuts: (held) => this.#shortcuts(state, held),
      queue: () => this.#queueControls(state),
      extras: (host, repeat, held) => {
        this.#homeExtras.request();
        if (!repeat && this.#homeExtras.status === "failed") return chunkStatus("failed", this.localize, this.#retry);
        return this.#homeExtras.value?.renderHomeExtras(host, repeat, held);
      },
      styled: () => {
        // Defer the first style request, but keep the core controls once it settles.
        if (state.optionalUiReady) this.#homeExtras.request();
        return this.#homeExtras.status === "ready" || this.#homeExtras.status === "failed";
      },
    });
  }

  // The saved plans and areas this user pinned (owner, 2026-10-13), drawn by
  // the views chunk, which loads only when there is a shortcut or a failed
  // read to show.
  #shortcuts(state: WorkspaceState, held: boolean) {
    const { status, pins } = state.homePins;
    if (status === "error" || pins.length) this.#home.request();
    if (!this.#home.value) return nothing;
    this.#shortcutList ??= new this.#home.value.HomeShortcutList();
    return this.#shortcutList.render({
      state,
      t: this.#t,
      held,
      move: (pin, direction) => {
        this.#intent({ type: "move-home-pin", pin, direction });
        return this.updateComplete.then(() => undefined);
      },
      emit: this.#intent,
      launch: ({ key, intent, planRun, action }) => {
        // Home stands in for the plan's Run view while its shortcut starts.
        if (planRun) this.#pinRun = planRun;
        this.#homeLauncher = key;
        this.#intent(intent);
        if (action) this.#dispatchAction(action);
      },
    }, () => this.requestUpdate());
  }

  #workflowBody(state: WorkspaceState, narrow: boolean) {
    if (state.workflow === "none") return this.#entry(state);
    const tools = this.#tools(state.workflow);
    if (tools !== "ready") {
      // A phone's draw sheet rests at peek, with the body below it, so the
      // line, loading or failed, sits in .sheet-tools, above the drawing tools
      // so they stay put when it goes.
      return narrow && state.workflow === "draw"
        ? nothing
        : chunkStatus(tools, this.localize, this.#retry, this.#workflowStatusCopy(state.workflow));
    }
    return this.#views(state).value?.renderWorkflow(state, narrow, {
      draftOwner: state.workflow === "photos" ? this.#photoDraftOwner : this,
      backend: this.backend, localize: this.localize, dates: this.dates, retry: this.#retry,
      mapCanvas: state.workflow === "robot" ? this.renderRoot.querySelector(".map-canvas") : null,
      captureDialogLauncher: this.#spaceIntent,
      runPlan: (event) => {
        this.#intent({ type: "select-plan", planId: event.detail.planId });
        this.#dispatchAction("run-plan");
      },
    }) ?? nothing;
  }

  // The heading and notice slot sit outside the scroller, so they stay put
  // and never cover a control the body scrolls into view.
  // Back: a chevron with the parent's name, to where Escape and browser Back
  // go (spaces.ts parentOf). A space's root has none, and Edit has Cancel.
  #back(state: WorkspaceState) {
    const parent = parentOf(state);
    if (parent === null || (state.workflow === "plan" && state.planView === "edit")) return nothing;
    // A redraw goes back to its area by the area's own name.
    const name = parent === "areaReview" ? state.areaDraft.name : this.#workflowCopy({ ...state, workflow: parent }).title;
    return html`<button
      class="panel-back ms-btn ms-btn--secondary"
      type="button"
      aria-label=${this.#t("v4_back_to", "Back to {name}", { name })}
      data-dialog-launcher="discardDraft"
      @click=${(event: Event) => this.#leave(parent === "areaReview"
        ? { type: "select-area", areaId: state.areaDraft.id, workflow: "areaReview" } : { type: "open-workflow", workflow: parent },
      event.currentTarget)}
    >${icon(iconBack, { directional: true })}<span class="ms-btn__label"><bdi>${name}</bdi></span></button>`;
  }

  // An error shows in one place: the slot leaves one the toast is showing,
  // and takes it when the toast closes. A comparison hides the map and its
  // toast, so the slot keeps it then.
  #panelTop(state: WorkspaceState, toast: WorkspaceNotice | null, drawHint?: string) {
    const plan = state.workflow === "plan";
    const title = this.#workflowCopy(state).title;
    const notice = state.notice?.key === "v4_notice_command_hold_cleared" ? null : state.notice;
    return html`
      <div class="panel-top">
        <div class="panel-heading">
          ${drawHint !== undefined && this.#sheet.detent === "peek" ? nothing : this.#back(state)}
          <h2 id="workspace-title" class=${state.workflow === "none" ? "ms-sr-only" : nothing} tabindex="-1">${(plan && this.#plans.value?.planTitle(state, title, this.#t)) || (state.workflow === "areaReview" && state.areaDraft.id !== null ? html`<bdi>${title}</bdi>` : title)}</h2>
          ${plan || state.workflow === "areaReview" ? this.#plans.value?.planTools(state, this.localize, this.#captureDialogLauncher) : nothing}
          ${drawHint ? html`<p class="ms-meta draw-hint">${drawHint}</p>` : nothing}
        </div>
        ${state.command === "failed" && (state.notice?.key === unconfirmed.key || (state.unconfirmedStart && !state.notice))
          ? html`<p class="ms-meta" data-notice-slot>${this.#t("v4_check_matic", "Check the robot before sending another command.")}</p>`
          : notice && !(notice === toast && toast.tone === "error" && !state.comparisonActive) ? html`<div class="notice" data-notice-slot data-tone=${notice.tone}>${this.#noticeBody(notice, this.#closeNotice, this.#t("v4_close", "Close"))}</div>` : nothing}
      </div>
    `;
  }

  #panel(state: WorkspaceState, narrow: boolean) {
    const { description } = this.#workflowCopy(state);
    // Home's demoted cards need a reason even when its visible copy is concise.
    const heldReason = state.workflow === "none" && !description && state.smartStop && homeState(state) === "read-only"
      ? this.#t("v4_live_read_only_held_reason", "Cleaning is unavailable while the map is read only.")
      : "";
    return html`
      ${description ? html`<p class="panel-description" id=${state.workflow === "none" ? "home-reason" : nothing}>${description}</p>` : nothing}
      ${heldReason ? html`<span class="ms-sr-only" id="home-reason">${heldReason}</span>` : nothing}
      ${this.roomSelectionStatus === "loading" || this.roomSelectionStatus === "failed"
        ? chunkStatus(this.roomSelectionStatus, this.localize, this.#retryRoomSelection) : nothing}
      ${this.#workflowBody(state, narrow)}
    `;
  }

  #workflowCopy(state: WorkspaceState): { readonly title: string; readonly description: string } {
    if (state.workflow === "none") return homeWorkflowCopy(state, this.localize);
    const copy = this.#shared(state)?.workflowCopy(state, this.localize);
    if (copy) return copy;
    const title = state.workflow === "plan"
      ? state.planView === "run" ? state.planDraft.name
        : state.planDraft.id ? this.#t("v4_edit_plan", "Edit plan") : this.#t("v4_new_plan", "New plan")
      : state.workflow === "rooms" ? this.#t("v4_choose_rooms", "Choose rooms")
        : state.workflow === "draw" ? this.#t("v4_draw_area", "Draw an area")
          : state.workflow === "plans" ? this.#t("v4_space_plans", "Plans")
            : state.workflow === "areas" ? this.#t("v4_custom_areas", "Custom areas")
              : state.workflow === "areaReview" ? this.#t("v4_name_this_area", "Name this area")
                : state.workflow === "history" ? this.#t("v4_map_history", "Map history")
                  : state.workflow === "robot" ? this.#t("v4_robot_settings", "Robot settings")
                    : state.workflow === "photos" ? this.#t("v4_photos", "Photos")
                      : this.#t("v4_space_activity", "Activity");
    return { title, description: "" };
  }

  // Keep a single workflow panel: the same element is a wide grid column or
  // narrow bottom sheet. Duplicate hidden panels break launcher focus return
  // and make primary actions ambiguous.
  protected override render() {
    // Home stands in for the Run view while a shortcut's run starts (#pinRun).
    const state: WorkspaceState = this.#pinRun ? { ...this.state, workflow: "none" } : this.state;
    const title = this.#t("map_studio_title", "Matic Map");
    const openDrawer = this.drawer && !state.fullMap ? this.#t("v4_open_navigation", "Open Home Assistant sidebar") : null;
    const narrow = this.#sheet.narrow ?? state.narrowHint;
    const compact = narrow && this.#sheet.compact;
    const fullSheet = narrow && !state.fullMap && this.#sheet.detent === "full";
    const liveStatus = statusCopy(state, this.localize, this.dates);
    const status = this.#homeExtras.value?.homeStatus(state, liveStatus, this.#t, this.localize, this.dates?.language) ?? liveStatus;
    const nowParts = { status, actions: selectNowActions(state), localize: this.localize,
      onAction: (id: NowActionId) => this.#dispatchAction(id),
      onOpen: status.history ? () => this.#intent({ type: "open-run", runId: status.history! }) : null };
    const now = nowBar(nowParts);
    // No access, no robot or the selected one gone: Home says so, and no space opens.
    const tabs = spacesClosed(state) ? nothing : spaceTabs(activeSpace(state), narrow, this.#t, this.#openSpace);
    const selectedRobotUnavailable = isSelectedRobotUnavailable(state);
    const robot = !state.host.robotCount ? null : selectedRobotUnavailable ? this.#t("v4_selected_robot_unavailable", "Selected robot unavailable") : robotName(state);
    const shared = this.#shared(state);
    const selectedPrimary: PrimaryAction | NoButtonAction = selectGlobalPrimaryAction(state)
      ?? shared?.selectPrimaryAction(state) ?? { id: "workflow-loading", enabled: false };
    const drawOverlayReady = !state.map.available || this.#drawOverlayStatus === "ready";
    const { primary, redraw, tertiary } = shared?.areaActions(state, selectedPrimary, drawOverlayReady)
      ?? { primary: selectedPrimary, redraw: null, tertiary: null };
    const secondary = redraw ?? selectGoToRoomAction(state);
    // The one Draw hint, above the sheet's tool rows so it reads at peek. The
    // sheet grows upwards, so its arrival with the views chunk moves no tool.
    const sheetHint = narrow && state.workflow === "draw" && this.#plans.value?.drawHint(this.#t, state);
    const canToggleWorkspace = state.fullMap || (
      state.host.administrator && state.host.robotCount > 0 && state.map.available
    );
    const discard = state.dialog === "discardDraft";
    const dialog = discard ? this.#dialogView.value?.draftConfirmation(state, this.#t)
      : state.dialog === null ? undefined : this.#views(state).value?.dialogCopy(state.dialog, state, this.localize);
    const showDialog = discard || Boolean(dialog);
    if (showDialog && this.#dialogView.status === "idle") this.#dialogView.request();
    // Discard changes? offers the save the primary would make, and holds every
    // button while that save is in flight.
    const busy = discard && (state.command === "pending" || this.#dialogSave !== null);
    const save = discard && (primary.id === "save-plan" || primary.id === "save-area") && (primary.enabled || busy) ? primary.id : null;
    const showDrawTools = narrow && state.workflow === "draw";
    const [sheetOffset, toastOffset] = mapOffsets(state.fullMap, narrow, state.workflow === "draw", this.#sheet.offset);
    const help = !this._helpOpen ? null : this.#mapHelpView.value
      ? this.#mapHelpView.value.renderMapHelp({ state, coarse: window.matchMedia("(any-pointer: coarse)").matches, t: this.#t, close: () => this.#closeHelp(true) })
      : chunkStatus(this.#mapHelpView.status, this.localize, this.#retry);
    const drawReady = this.#plans.status === "ready" && this.#outline.status === "ready"
      && this.#drawTools.status === "ready"
      && (!state.map.available || this.#drawOverlayStatus === "ready");
    const precisionOpen = drawReady && state.precisionOpen && state.workflow === "draw";
    // A modal dialog makes everything outside it inert, which would silence
    // the regions, so they render inside the open dialog instead (once).
    const dialogReady = Boolean(dialog && this.#dialogView.status === "ready");
    const waitingForDialog = showDialog && !dialogReady && this.#dialogView.status !== "failed";
    const moving = waitingForDialog || dialogReady !== this.#liveInDialog;
    const live = html`<div class="ms-sr-only" aria-live="polite" aria-atomic="true">${moving ? "" : this._polite}</div>
        <div class="ms-sr-only" role="alert" aria-atomic="true">${moving ? "" : this._alert}</div>`;
    const toast = this._toast && shouldToast(this._toast, status, !state.fullMap && (showDrawTools || !narrow || this.#sheet.detent !== "peek"),
      this.#t(this._toast.key, this._toast.fallback, this._toast.placeholders)) ? this._toast : null;
    return html`
      <div class=${`root ${narrow ? "narrow" : "wide"}${compact ? " compact" : ""}`} @keydown=${this.#keyboard}>
        <button class="skip-link ms-btn ms-btn--primary" type="button" @click=${this.#skipToMap}>${this.#t("v4_skip_to_map", "Skip to the map")}</button>
        <button class="skip-link ms-btn ms-btn--primary" type="button" @click=${this.#skipToWorkspace}>${this.#t("v4_skip_to_workspace", "Skip to the panel")}</button>
        <div class="app">
          <header class="app-bar">
            <h1 class="title" aria-label=${title}>${openDrawer ? html`<button
              type="button" class="ms-btn" aria-label="${title} · ${openDrawer}" title=${openDrawer}
              @click=${() => this.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true }))}
            ><span>${title}</span>${icon(iconChevronDown)}</button>` : title}</h1>
            ${robot === null ? nothing : html`<button
              class="robot-name ms-btn"
              aria-label=${this.#t("v4_settings_for_robot", "Settings {robot}", { robot })}
              type="button"
              title=${this.#t("v4_robot_settings", "Robot settings")}
              data-dialog-launcher="discardDraft"
              @click=${this.#openRobot}
            >${icon(iconSettings)}${state.robots.length > 1 ? html`<bdi>${robot}</bdi>` : nothing}</button>`}

            ${canToggleWorkspace ? html`
              <button
                class="workspace-toggle ms-btn ms-btn--icon"
                type="button"
                aria-label=${this.#t("v4_full_map", "Full map")}
                aria-pressed=${String(state.fullMap)}
                title=${this.#t("v4_full_map", "Full map")}
                @click=${this.#toggleWorkspace}
              >${icon(iconFullMap)}</button>
            ` : nothing}
          </header>

          <main class=${`workspace ${state.fullMap ? "full-map" : ""} ${state.comparisonActive ? "comparison" : ""}`} style=${sheetOffset}>
            <div class="canvas">
              <${mapCanvasTag}
                class="map-canvas"
                style=${sheetOffset}
                @matic-workspace-intent=${this.#mapIntent}
                @matic-map-help=${this.#mapHelp}
                .state=${state}
                .scheme=${this.scheme}
                .localize=${this.localize}
                .dates=${this.dates}
                .outlineEditor=${this.#outline.value}
                .renderDrawTools=${this.#drawTools.value?.renderDrawTools}
                .drawReady=${drawReady}
                .onDrawOverlayStatus=${this.#drawOverlayStatusChanged}
                .retry=${this.#retry}
                .narrow=${narrow}
                ?data-short=${compact && fullSheet}
                ?data-sheet-full=${fullSheet}
                .optionsSheet=${this.#sheet}
                .help=${help}
                .recipes=${state.workflow === "draw" ? this.#plans.value?.drawRecipes(this.#t) ?? null : null}
              >${this.#floorSwitcher(state)}
                ${fullSheet ? html`
                  <button class="sheet-scrim" slot="scrim" data-map-control type="button"
                    aria-label=${this.#t("v4_collapse_sheet", "Collapse panel")}
                    @click=${() => this.#sheet.setDetent("peek")}
                  ></button>
                ` : nothing}
              </${mapCanvasTag}>
              ${state.roomCandidates.length
                ? (this.#candidates.request(), this.#candidates.value?.renderRoomCandidates(state, this.#intent, this.#t)) ?? nothing
                : nothing}
              <div
                class="notice notice-toast"
                data-notice-toast
                role="region"
                aria-label=${this.#t("v4_notifications", "Notifications")}
                data-tone=${toast?.tone ?? nothing}
                style=${toastOffset}
                ?hidden=${!toast}
                @pointerenter=${this.#holdToast}
                @focusin=${this.#holdToast}
                @pointerleave=${this.#releaseToast}
                @focusout=${this.#releaseToast}
              >${toast ? this.#noticeBody(toast, this.#closeToast, this.#t("v4_hide_notification", "Hide notification")) : nothing}</div>
            </div>

            <aside
              id="map-workspace"
              class=${narrow ? "inspector mobile-sheet" : "inspector"}
              data-detent=${narrow ? this.#sheet.detent : nothing}
              data-workflow=${state.workflow}
              aria-label=${this.#t("v4_map_workspace", "Cleaning panel")}
            >
              ${narrow ? html`
                <div
                  class="sheet-grip"
                  @pointerdown=${this.#sheet.gripDown}
                  @pointermove=${this.#sheet.gripMove}
                  @pointerup=${this.#sheet.gripUp}
                  @pointercancel=${this.#sheet.gripUp}
                >
                  <span class="sheet-handle" role="presentation"></span>
                  ${state.fullMap ? nothing : now}
                  ${compact ? this.#actionBar(state, primary, secondary, tertiary) : nothing}
                  ${/* step is always +1 or -1 */ (compact ? [this.#sheet.detent === "full" ? -1 : 1] as const : [1, -1] as const).map((step) => html`<button
                    class="skip-link ms-btn ms-btn--primary"
                    type="button"
                    aria-controls="sheet-panel"
                    ?disabled=${this.#helpReturnsFull || this.#sheet.detent === (step < 0 ? "peek" : "full")}
                    @click=${() => this.#sheet.step(step)}
                  >${step < 0 ? this.#t("v4_show_less", "Collapse panel") : this.#t("v4_show_more", "Expand panel")}</button>`)}
                </div>
                ${showDrawTools ? html`
                  <div class="sheet-tools">
                    ${this.#panelTop(state, toast, sheetHint || "")}
                    ${this.#plans.value?.recover(this, this.#intent, this.#t)}
                    ${chunkStatus(this.#tools("draw"), this.localize, this.#retry, this.#workflowStatusCopy("draw"))}
                    ${precisionOpen ? html`<${precisionControlsTag} class="sheet-precision" .state=${state} .localize=${this.localize}></${precisionControlsTag}>` : nothing}
                    ${drawReady ? this.#drawTools.value?.renderDrawTools(state, { intent: this.#intent, openBrush: () => this.#intent({ type: "set-precision-open", value: !this.state.precisionOpen }), t: this.#t }, "grid") : nothing}
                  </div>
                ` : nothing}
              ` : state.fullMap ? nothing : html`${now}${tabs}`}
              <section class=${narrow ? "sheet-panel" : "workflow"} id=${narrow ? "sheet-panel" : nothing}
                @pointerdown=${narrow ? this.#sheet.bodyDown : nothing}
                @pointermove=${narrow ? this.#sheet.bodyMove : nothing}
                @pointerup=${narrow ? this.#sheet.bodyUp : nothing}
                @pointercancel=${narrow ? this.#sheet.bodyUp : nothing}>
                ${showDrawTools ? nothing : this.#panelTop(state, toast)}
                <div class=${narrow ? "sheet-body" : "workflow-body"} role="region" aria-labelledby="workspace-title">${this.#panel(state, narrow)}</div>
                ${narrow || (!shared && state.command === "failed" && this.#tools(state.workflow) === "loading") ? nothing : this.#actionBar(state, primary, secondary, tertiary)}
              </section>
              ${narrow && !compact ? this.#actionBar(state, primary, secondary, tertiary) : nothing}
              ${narrow && this.#sheet.detent !== "peek" ? tabs : nothing}
            </aside>

            ${state.fullMap ? html`
              ${nowBar({ ...nowParts,
                pillExit: html`<button
                  class="now-exit ms-btn ms-btn--lg ms-btn--secondary"
                  type="button"
                  title=${this.#t("v4_exit_full_map", "Exit full map")}
                  @click=${this.#exitFullMap}
                >${icon(iconExitFullMap)}<span class="ms-btn__label${narrow ? " ms-sr-only" : ""}">${this.#t("v4_exit_full_map", "Exit full map")}</span></button>` })}
            ` : nothing}
          </main>
        </div>

        ${dialogReady ? nothing : live}

        ${dialog && this.#dialogView.value
          ? this.#dialogView.value.renderDialog(this.#dialogHost, dialog, live, busy, discard, save)
          : showDialog ? chunkStatus(this.#dialogView.status, this.localize, this.#retry) : nothing}
      </div>
    `;
  }
}

if (!customElements.get(SHELL_TAG)) {
  customElements.define(SHELL_TAG, MaticMapShellV4);
}
