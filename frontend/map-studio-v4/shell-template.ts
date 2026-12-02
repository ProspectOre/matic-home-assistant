import { nothing } from "lit";
import { html, unsafeStatic } from "lit/static-html.js";
import type {
  ColorScheme, DateFormat, Localize, NoticePlaceholders, NoButtonAction,
  PrimaryAction, SaveSettled, WorkspaceIntent, WorkspaceNotice, WorkspaceState, Workflow,
  AcknowledgeQueueUncertainAction, DeleteSharedCadenceAction, QueueChangeAction, ResetCadenceAction,
} from "./contracts";
import type { SheetController } from "./sheet-controller";
import type { ChunkStatus, ChunkStatusCopy, LazyChunk } from "./lazy-chunk";
import type { Space } from "./spaces";
import type { DialogPresentation } from "./dialog-copy";
import type { RendererModuleStatus } from "./renderer-controller";
import type { OutlineEditor } from "./outline-editor";
import { MAP_CANVAS_TAG, PRECISION_CONTROLS_TAG } from "./element-tags";
import { icon, iconChevronDown, iconChevronUp, iconExitFullMap, iconFullMap, iconMenu } from "./icons";
import { nowBar, selectNowActions, type NowActionId } from "./now-bar";
import { mapOffsets, robotName, shouldToast, spacesClosed, statusCopy } from "./shell-presentation";
import { spaceTabs } from "./space-tabs";
import { spaceOf } from "./spaces";
import { selectGlobalPrimaryAction, selectGoToRoomAction, canStartMotion, canEditCoordinates, deleteSubject, heldReasonKey, isSelectedRobotUnavailable } from "./state";
import { chunkStatus } from "./lazy-chunk";
import type { ShellWorkspaceView } from "./shell-workspace-view";

const mapCanvasTag = unsafeStatic(MAP_CANVAS_TAG);
const precisionControlsTag = unsafeStatic(PRECISION_CONTROLS_TAG);
type SpaceModule = typeof import("./space-shell");

export interface ShellTemplateHost {
  readonly state: WorkspaceState; readonly pinRun: string | null; readonly sheet: SheetController;
  readonly localize: Localize | undefined; readonly dates: DateFormat | undefined; readonly scheme: ColorScheme;
  readonly helpOpen: boolean; readonly helpReturnsFull: boolean; readonly polite: string; readonly alert: string;
  readonly toast: WorkspaceNotice | null; readonly liveInDialog: boolean; readonly dialogSave: object | null;
  readonly drawOverlayStatus: ChunkStatus;
  readonly drawTools: LazyChunk<typeof import("./draw-tools")>;
  readonly outline: LazyChunk<OutlineEditor>;
  readonly plans: LazyChunk<typeof import("./plans-space")>;
  readonly home: LazyChunk<typeof import("./home-space")>;
  readonly candidates: LazyChunk<typeof import("./room-candidates")>;
  readonly mapHelpView: LazyChunk<typeof import("./map-help")>;
  readonly views: (state: WorkspaceState) => LazyChunk<SpaceModule>;
  readonly shared: (state: WorkspaceState) => SpaceModule | undefined;
  readonly workspaceView: ShellWorkspaceView;
  readonly t: (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
  readonly intent: (intent: WorkspaceIntent) => void;
  readonly dispatchAction: (action: string | ResetCadenceAction | DeleteSharedCadenceAction | QueueChangeAction | AcknowledgeQueueUncertainAction, settled?: SaveSettled) => void;
  readonly keyboard: (event: KeyboardEvent) => void; readonly skipToMap: () => void; readonly skipToWorkspace: () => void;
  readonly toggleNavigation: () => void; readonly toggleWorkspace: (event: Event) => void; readonly openRobot: (event: Event) => void;
  readonly openSpace: (space: Space, launcher: EventTarget | null) => void; readonly mapIntent: (event: Event) => void; readonly mapHelp: (event: Event) => void;
  readonly drawOverlayStatusChanged: (status: RendererModuleStatus) => void; readonly retry: (event: Event) => void;
  readonly exitFullMap: () => void; readonly closeHelp: (restoreFocus: boolean) => void; readonly closeToast: () => void;
  readonly holdToast: (event: Event) => void; readonly releaseToast: (event: Event) => void;
  readonly cancelTopLayer: () => void; readonly dialogClosed: (event: Event) => void; readonly keepDraft: () => void; readonly dismissDialog: () => void;
  readonly confirmDialog: (presentation: DialogPresentation) => void; readonly dialogSaveSettled: (token: object, saved: boolean) => void;
  readonly onDialogSave: (token: object) => void;
  readonly tools: (workflow: Workflow) => ChunkStatus; readonly workflowStatusCopy: (workflow: Workflow) => ChunkStatusCopy | undefined;
  readonly requestUpdate: () => void;
}

export const renderShell = (host: ShellTemplateHost) => {
    // Home stands in for the Run view while a shortcut's run starts (#pinRun).
    const state: WorkspaceState = host.pinRun ? { ...host.state, workflow: "none" } : host.state;
    const narrow = host.sheet.narrow ?? state.narrowHint;
    const compact = narrow && host.sheet.compact;
    const fullSheet = narrow && !state.fullMap && host.sheet.detent === "full";
    const status = statusCopy(state, host.localize, host.dates);
    const nowParts = { status, actions: selectNowActions(state), localize: host.localize,
      onAction: (id: NowActionId) => host.dispatchAction(id),
      onOpen: status.history && state.lastRun ? () => host.intent({ type: "open-run", runId: state.lastRun!.runId }) : null };
    const now = nowBar(nowParts);
    // No access, no robot or the selected one gone: Home says so, and no space opens.
    const tabs = spacesClosed(state) ? nothing : spaceTabs(spaceOf(state.workflow, state), narrow, host.t, host.openSpace);
    const selectedRobotUnavailable = isSelectedRobotUnavailable(state);
    const robot = selectedRobotUnavailable ? host.t("v4_selected_robot_unavailable", "Selected robot unavailable") : robotName(state);
    const selectedPrimary: PrimaryAction | NoButtonAction = selectGlobalPrimaryAction(state)
      ?? host.shared(state)?.selectPrimaryAction(state)
      ?? { id: "workflow-loading", enabled: false };
    const drawOverlayReady = !state.map.available || host.drawOverlayStatus === "ready";
    const primary: typeof selectedPrimary = !drawOverlayReady && (selectedPrimary.id === "review-area" || selectedPrimary.id === "save-area")
      ? { ...selectedPrimary, enabled: false,
        reason: "Wait for map drawing to load before reviewing or saving this area.",
        reasonKey: "v4_draw_overlay_action_unavailable" } as typeof selectedPrimary
      : selectedPrimary;
    // The area review pairs Redraw with its primary, held with the command's reason.
    const held = heldReasonKey(state);
    const redraw: PrimaryAction | null = state.workflow === "areaReview"
      ? { id: "redraw", label: "Redraw", labelKey: "v4_edit_outline", kind: "neutral", enabled: !held, ...(held ?? {}) }
      : null;
    const secondary = redraw ?? selectGoToRoomAction(state);
    const tertiary: PrimaryAction | null = state.workflow === "areaReview" && state.areaDraft.id === null
      ? {
        id: "clean-area-once",
        label: "Clean once",
        labelKey: "v4_clean_area_once",
        kind: "neutral",
        enabled: state.draw.circles.length > 0 && canStartMotion(state) && canEditCoordinates(state),
        ...(!state.draw.circles.length ? { reason: "Draw an area to clean it.", reasonKey: "v4_reason_run_area_draw" }
          : canStartMotion(state) && canEditCoordinates(state) ? {}
              : { reason: "Can't clean this area until the map and robot are ready.", reasonKey: "v4_reason_run_area_unavailable" }),
      }
      : null;
    // The one Draw hint, above the sheet's tool rows so it reads at peek. The
    // sheet grows upwards, so its arrival with the views chunk moves no tool.
    const sheetHint = narrow && state.workflow === "draw" && host.plans.value?.drawHint(host.t, state);
    const canToggleWorkspace = state.fullMap || (
      state.host.administrator && state.host.robotCount > 0 && state.map.available
    );
    const plan = state.workflow === "plan";
    // The shell asks before a draft is lost, so its copy is here: a draft can
    // be dirty in Draw while the views chunk failed. Every other dialog opens
    // from a control in the views chunk, which carries its copy.
    const discard = state.dialog === "discardDraft";
    // The saved plan or area by its saved name, else a new one.
    const saved = discard ? deleteSubject(state, plan ? "confirmDeletePlan" : "confirmDeleteArea")?.name : undefined;
    const dialog: DialogPresentation | undefined = discard ? {
      title: host.t("v4_discard_title", "Discard changes?"),
      detail: saved === undefined
        ? plan
          ? host.t("v4_discard_new_plan_detail", "This new plan hasn't been saved, and discarding it can't be undone.")
          : host.t("v4_discard_new_area_detail", "This new area hasn't been saved, and discarding it can't be undone.")
        : plan
          ? host.t("v4_discard_plan_detail", "Your changes to \"{name}\" haven't been saved, and discarding them can't be undone.", { name: saved })
          : host.t("v4_discard_area_detail", "Your changes to \"{name}\" haven't been saved, and discarding them can't be undone.", { name: saved }),
      cancelLabel: host.t("v4_keep_area_editing", "Keep editing"),
      confirmLabel: host.t("v4_discard", "Discard"),
      action: "discard",
    } : state.dialog === null ? undefined : host.views(state).value?.dialogCopy(state.dialog, state, host.localize);
    // Discard changes? offers the save the primary would make, and holds every
    // button while that save is in flight.
    const busy = discard && (state.command === "pending" || host.dialogSave !== null);
    const save = discard && (primary.id === "save-plan" || primary.id === "save-area") && (primary.enabled || busy) ? primary.id : null;
    const showDrawTools = narrow && state.workflow === "draw";
    const [sheetOffset, toastOffset] = mapOffsets(state.fullMap, narrow, state.workflow === "draw", host.sheet.offset);
    const help = !host.helpOpen ? null : host.mapHelpView.value
      ? host.mapHelpView.value.renderMapHelp({ state, coarse: window.matchMedia("(any-pointer: coarse)").matches, t: host.t, close: () => host.closeHelp(true) })
      : chunkStatus(host.mapHelpView.status, host.localize, host.retry);
    const drawReady = host.plans.status === "ready" && host.outline.status === "ready"
      && host.drawTools.status === "ready"
      && (!state.map.available || host.drawOverlayStatus === "ready");
    const precisionOpen = drawReady && state.precisionOpen && state.workflow === "draw";
    // A modal dialog makes everything outside it inert, which would silence
    // the regions, so they render inside the open dialog instead (once).
    const moving = Boolean(dialog) !== host.liveInDialog;
    const live = html`<div class="ms-sr-only" aria-live="polite" aria-atomic="true">${moving ? "" : host.polite}</div>
        <div class="ms-sr-only" role="alert" aria-atomic="true">${moving ? "" : host.alert}</div>`;
    const toast = host.toast && shouldToast(host.toast, status, !state.fullMap && !(narrow && host.sheet.detent === "peek"),
      host.t(host.toast.key, host.toast.fallback, host.toast.placeholders)) ? host.toast : null;
    return html`
      <div class=${`root ${narrow ? "narrow" : "wide"}${compact ? " compact" : ""}`} @keydown=${host.keyboard}>
        <button class="skip-link ms-btn ms-btn--primary" type="button" @click=${host.skipToMap}>${host.t("v4_skip_to_map", "Skip to the map")}</button>
        <button class="skip-link ms-btn ms-btn--primary" type="button" @click=${host.skipToWorkspace}>${host.t("v4_skip_to_workspace", "Skip to the panel")}</button>
        <div class="app">
          <header class="app-bar">
            <button
              class="nav nav--menu ms-btn ms-btn--icon"
              type="button"
              aria-label=${host.t("v4_open_navigation", "Open Home Assistant sidebar")}
              title=${host.t("v4_open_navigation", "Open Home Assistant sidebar")}
              @click=${host.toggleNavigation}
            >${icon(iconMenu)}</button>
            <h1 class="title">${host.t("map_studio_title", "Matic Map")}</h1>
            ${robot === null ? nothing : html`<button
              class="robot-name ms-btn"
              type="button"
              title=${host.t("v4_robot_settings", "Robot settings")}
              data-dialog-launcher="discardDraft"
              @click=${host.openRobot}
            ><small>${host.t("v4_settings", "Settings")}</small> <bdi>${robot}</bdi></button>`}

            <span class="spacer"></span>
            ${canToggleWorkspace ? html`
              <button
                class="workspace-toggle ms-btn ms-btn--icon"
                type="button"
                aria-label=${host.t("v4_full_map", "Full map")}
                aria-pressed=${String(state.fullMap)}
                title=${host.t("v4_full_map", "Full map")}
                @click=${host.toggleWorkspace}
              >${icon(iconFullMap)}</button>
            ` : nothing}
          </header>

          <main class=${`workspace ${state.fullMap ? "full-map" : ""} ${state.comparisonActive ? "comparison" : ""}`} style=${sheetOffset}>
            <div class="canvas">
              <${mapCanvasTag}
                class="map-canvas"
                style=${sheetOffset}
                @matic-workspace-intent=${host.mapIntent}
                @matic-map-help=${host.mapHelp}
                .state=${state}
                .scheme=${host.scheme}
                .localize=${host.localize}
                .dates=${host.dates}
                .outlineEditor=${host.outline.value}
                .renderDrawTools=${host.drawTools.value?.renderDrawTools}
                .drawReady=${drawReady}
                .onDrawOverlayStatus=${host.drawOverlayStatusChanged}
                .retry=${host.retry}
                .narrow=${narrow}
                ?data-short=${compact && fullSheet}
                ?data-sheet-full=${fullSheet}
                .help=${help}
                .recipes=${state.workflow === "draw" ? host.plans.value?.drawRecipes(host.t) ?? null : null}
              >${host.workspaceView.floorSwitcher(state)}
                ${fullSheet ? html`
                  <button class="sheet-scrim" slot="scrim" data-map-control type="button"
                    aria-label=${host.t("v4_collapse_sheet", "Collapse panel")}
                    @click=${() => host.sheet.setDetent("peek")}
                  ></button>
                ` : nothing}
              </${mapCanvasTag}>
              ${state.roomCandidates.length ? html`<div style="position:absolute;inset-block-start:4rem;inset-inline-start:.75rem;max-inline-size:calc(100% - 1.5rem);z-index:6"
                @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); host.intent({ type: "show-room-candidates", roomIds: [] }); } }}
              >${(host.candidates.request(), host.candidates.value?.renderRoomCandidates(state, host.intent, host.t)) ?? nothing}</div>` : nothing}
              <div
                class="notice notice-toast"
                data-notice-toast
                role="region"
                aria-label=${host.t("v4_notifications", "Notifications")}
                data-tone=${toast?.tone ?? nothing}
                style=${toastOffset}
                ?hidden=${!toast}
                @pointerenter=${host.holdToast}
                @focusin=${host.holdToast}
                @pointerleave=${host.releaseToast}
                @focusout=${host.releaseToast}
              >${toast ? host.workspaceView.noticeBody(toast, host.closeToast, host.t("v4_hide_notification", "Hide notification")) : nothing}</div>
            </div>

            <aside
              id="map-workspace"
              class=${narrow ? "inspector mobile-sheet" : "inspector"}
              data-detent=${narrow ? host.sheet.detent : nothing}
              data-workflow=${state.workflow}
              aria-label=${host.t("v4_map_workspace", "Cleaning panel")}
            >
              ${narrow ? html`
                <div
                  class="sheet-grip"
                  @pointerdown=${host.sheet.gripDown}
                  @pointermove=${host.sheet.gripMove}
                  @pointerup=${host.sheet.gripUp}
                  @pointercancel=${host.sheet.gripUp}
                >
                  <span class="sheet-handle" role="presentation"></span>
                  ${state.fullMap ? nothing : now}
                  ${compact ? host.workspaceView.actionBar(state, primary, secondary, tertiary) : nothing}
                  ${/* step is always +1 or -1 */ (compact ? [host.sheet.detent === "full" ? -1 : 1] as const : [1, -1] as const).map((step) => html`<button
                    class="ms-btn ms-btn--icon ms-btn--sm"
                    type="button"
                    aria-label=${step < 0 ? host.t("v4_show_less", "Collapse panel") : host.t("v4_show_more", "Expand panel")}
                    aria-controls="sheet-panel"
                    ?disabled=${host.helpReturnsFull || host.sheet.detent === (step < 0 ? "peek" : "full")}
                    @click=${() => host.sheet.step(step)}
                  >${icon(step < 0 ? iconChevronDown : iconChevronUp)}</button>`)}
                </div>
                ${showDrawTools ? html`
                  <div class="sheet-tools">
                    ${chunkStatus(host.tools("draw"), host.localize, host.retry, host.workflowStatusCopy("draw"))}
                    ${sheetHint ? html`<p class="draw-hint sheet-hint">${sheetHint}</p>` : nothing}
                    ${precisionOpen ? html`<${precisionControlsTag} class="sheet-precision" .state=${state} .localize=${host.localize}></${precisionControlsTag}>` : nothing}
                    ${drawReady ? host.drawTools.value?.renderDrawTools(state, { intent: host.intent, openBrush: () => host.intent({ type: "set-precision-open", value: !host.state.precisionOpen }), t: host.t }, "grid") : nothing}
                  </div>
                ` : nothing}
                <div
                  class="sheet-panel"
                  id="sheet-panel"
                  @pointerdown=${host.sheet.bodyDown}
                  @pointermove=${host.sheet.bodyMove}
                  @pointerup=${host.sheet.bodyUp}
                  @pointercancel=${host.sheet.bodyUp}
                >
                  ${host.workspaceView.panelTop(state)}
                  <div class="sheet-body" role="region" aria-labelledby="workspace-title">${host.workspaceView.panel(state, narrow)}</div>
                </div>
                ${compact ? nothing : host.workspaceView.actionBar(state, primary, secondary, tertiary)}
                ${host.sheet.detent === "peek" ? nothing : tabs}
              ` : html`
                ${state.fullMap ? nothing : html`${now}${tabs}`}
                <section class="workflow">
                  ${host.workspaceView.panelTop(state)}
                  <div class="workflow-body" role="region" aria-labelledby="workspace-title">${host.workspaceView.panel(state, narrow)}</div>
                  ${host.workspaceView.actionBar(state, primary, secondary, tertiary)}
                </section>
              `}
            </aside>

            ${state.fullMap ? html`
              ${nowBar({ ...nowParts,
                pillExit: html`<button
                  class="now-exit ms-btn ms-btn--lg ms-btn--secondary"
                  type="button"
                  title=${host.t("v4_exit_full_map", "Exit full map")}
                  @click=${host.exitFullMap}
                >${icon(iconExitFullMap)}<span class="ms-btn__label${narrow ? " ms-sr-only" : ""}">${host.t("v4_exit_full_map", "Exit full map")}</span></button>` })}
            ` : nothing}
          </main>
        </div>

        ${dialog ? nothing : live}

        ${dialog ? html`
          <dialog
            class="ms-modal"
            aria-labelledby="dialog-title"
            aria-describedby="dialog-detail"
            @cancel=${(event: Event) => { event.preventDefault(); host.cancelTopLayer(); }}
            @close=${host.dialogClosed}
          >
            <h2 id="dialog-title" class="ms-modal__title">${discard ? html`<bdi dir="auto">${dialog.title}</bdi>` : dialog.title}</h2>
            <div id="dialog-detail" class="ms-modal__body">
              <p>${dialog.detail}</p>
              ${dialog.consequence ? html`<p>${dialog.consequence}</p>` : nothing}
              ${busy ? html`<p id="dialog-saving" role="status">${host.t("v4_notice_saving", "Saving…")}</p>` : nothing}
            </div>
            ${live}
            <div class="ms-modal__actions">
              <button
                class=${discard ? "ms-btn" : "ms-btn ms-btn--secondary"}
                type="button"
                autofocus
                aria-disabled=${busy ? "true" : nothing}
                aria-describedby=${busy ? "dialog-saving" : nothing}
                @click=${discard ? host.keepDraft : host.dismissDialog}
              >${dialog.cancelLabel}</button>
              ${save ? html`<button
                class="ms-btn ms-btn--secondary"
                type="button"
                aria-disabled=${busy ? "true" : nothing}
                aria-describedby=${busy ? "dialog-saving" : nothing}
                @click=${() => {
                  if (busy) return;
                  const token = {};
                  host.onDialogSave(token);
                  host.requestUpdate();
                  host.dispatchAction(save, (saved) => host.dialogSaveSettled(token, saved));
                }}
              >${host.t("v4_save", "Save")}</button>` : nothing}
              <button
                class="ms-btn ms-btn--primary ms-btn--danger"
                type="button"
                aria-disabled=${busy ? "true" : nothing}
                aria-describedby=${busy ? "dialog-saving" : nothing}
                @click=${() => { if (!busy) host.confirmDialog(dialog); }}
              >${dialog.confirmLabel}</button>
            </div>
          </dialog>
        ` : nothing}
      </div>
    `;
  }
