import { numberFormatter } from "./formatters";
import { mdiCircleOutline as iconBrush, mdiDeleteSweepOutline as iconClear, mdiEraser as iconErase, mdiCursorMove as iconMoveMap, mdiBrush as iconPaint, mdiRedo as iconRedo, mdiUndo as iconUndo } from "@mdi/js";
import { html, nothing, type TemplateResult } from "lit";

import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import { PRECISION_CONTROLS_TAG } from "./element-tags";
import "./precision-controls";
import type { Translate } from "./plan-copy";
import type { Localize, WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconNewArea } from "./icons";
import { heldReasonKey } from "./state";

export { drawRecipes } from "./draw-recipes";

const precisionControlsTag = unsafeStatic(PRECISION_CONTROLS_TAG);

// One hint for the tool in hand and how far the drawing is, worded for the
// pointer that will use it; Move map needs none. The keyboard recipes are
// assistive text on the map (map-help.ts).
export const drawHint = (t: Translate, state: WorkspaceState): string | null => {
  const floorToken = state.resources.areas.value?.floorToken;
  if (state.resources.areas.status === "error") {
    return t("v4_area_map_unavailable", "Home Assistant couldn't confirm the current floor. Try again before drawing.");
  }
  if (!floorToken) return t("v4_area_map_loading", "Checking the current map…");
  const { zone } = state.areaDraft;
  if (state.areaDraftFloorToken !== null && state.areaDraftFloorToken !== floorToken) {
    // "Add zone" gives a zone's own reason.
    if (zone) return null;
    return t("v4_area_map_changed", "The map changed. Redraw this area on the current map.");
  }
  const { tool } = state.draw;
  if (tool === "pan") return null;
  const coarse = window.matchMedia("(any-pointer: coarse)").matches;
  if (tool === "outline") {
    const placed = state.draw.outline?.points.length ?? 0;
    if (placed > 0 && placed < 3) return placed === 1
      ? t("v4_points_more", "Add 2 more points to make an area") : t("v4_points_more_one", "Add 1 more point to make an area");
    if (placed) return t("v4_points_adjust", "Drag a point to move it, or “+” to add one between two");
    return coarse
      ? t("v4_points_hint_touch", "Tap to add points · two fingers to move the map")
      : t("v4_points_hint_pointer", "Click to add points · right-drag to move the map");
  }
  if (tool === "erase") return coarse
    ? t("v4_erase_hint_touch", "Drag to erase · two fingers to move the map")
    : t("v4_erase_hint_pointer", "Drag to erase · right-drag or Space-drag to move the map");
  return coarse
    ? t("v4_draw_hint_touch", "Drag to paint · two fingers to move the map")
    : t("v4_draw_hint_pointer", "Drag to paint · right-drag or Space-drag to move the map");
};

/** The toolbar and brush panel become interactive together. */
export const renderDrawControls = (
  state: WorkspaceState, narrow: boolean, intent: (value: WorkspaceIntent) => void, t: Translate, localize?: Localize,
) => {
  const brush = narrow ? state.precisionOpen : state.draw.tool === "paint" || state.draw.tool === "erase";
  const openBrush = narrow ? () => intent({ type: "set-precision-open", value: !state.precisionOpen }) : null;
  return staticHtml`
    ${renderDrawTools(state, { intent, openBrush, t })}
    ${brush ? staticHtml`<${precisionControlsTag} class="sheet-precision" .state=${state} .localize=${localize}></${precisionControlsTag}>` : nothing}
  `;
};

// The drawing tools, in the panel at every width.
//
// Points · Paint · Erase · Move map | Undo · Redo · Clear | Brush
//
// The primary ("Name and save" or "Done") is the
// workflow's and lives in the action bar.
interface DrawToolsHandlers {
  readonly intent: (intent: WorkspaceIntent) => void;
  /** Null where the brush settings are always shown. */
  readonly openBrush: (() => void) | null;
  readonly t: Translate;
}

const TOOLS = ["outline", "paint", "erase", "pan"] as const;

const renderDrawTools = (
  state: WorkspaceState,
  handlers: DrawToolsHandlers,
): TemplateResult => {
  const { draw } = state;
  // Brush settings left open as the page widened would take the next Escape or Back.
  if (!handlers.openBrush && state.precisionOpen) queueMicrotask(() => handlers.intent({ type: "set-precision-open", value: false }));
  const brush = numberFormatter(state.locale, { style: "unit", unit: "centimeter", unitDisplay: "short" }).format(Math.round(draw.brushMeters * 100));
  const key = heldReasonKey(state);
  const held = state.areaDraft.zone?.busy ? handlers.t("v4_zone_sending", "Waiting for the robot's map to show it…")
    : key ? handlers.t(key.reasonKey, key.reason) : null;
  // Every tool carries its name as a tooltip: a small phone drops the labels.
  const edit = (idle: boolean, path: string, label: string, intent: WorkspaceIntent, directional = false) => html`<button
    class="ms-btn"
    type="button"
    title=${label}
    ?disabled=${!held && idle}
    aria-disabled=${held ? "true" : nothing}
    aria-describedby=${held ? "draw-held-reason" : nothing}
    @click=${() => { if (!held) handlers.intent(intent); }}
  >${icon(path, { directional })}<span class="ms-btn__label">${label}</span></button>`;
  const brushTool = draw.tool !== "outline" && handlers.openBrush ? html`<button
    class="ms-btn draw-brush"
    type="button"
    aria-label=${handlers.t("v4_brush_button", "Brush width, {brush}. Opens brush settings.", { brush })}
    aria-expanded=${String(state.precisionOpen)}
    aria-haspopup="dialog"
    aria-description=""
    title=${handlers.t("v4_brush_button", "Brush width, {brush}. Opens brush settings.", { brush })}
    @click=${handlers.openBrush}
  >${icon(iconBrush)}<span class="ms-btn__label">${handlers.t("v4_brush", "Brush · {brush}", { brush })}</span></button>` : nothing;
  return html`
    <div
      class="draw-tools ms-cluster"
      data-zone=${String(brushTool === nothing)}
      role="toolbar"
      aria-label=${handlers.t("v4_draw_tools", "Draw area tools")}
      data-map-control
    >
      ${TOOLS.map((tool) => {
        const label = tool === "outline" ? handlers.t("v4_zone_tool", "Points")
          : tool === "paint" ? handlers.t("area_paint", "Paint")
          : tool === "erase" ? handlers.t("area_erase", "Erase")
          : handlers.t("move_map", "Move map");
        return html`
        <button
          class="ms-btn"
          type="button"
          title=${label}
          aria-pressed=${String(draw.tool === tool)}
          ?disabled=${state.areaDraft.zone?.busy}
          data-tool=${tool}
          @click=${() => handlers.intent({ type: "set-draw-tool", tool })}
        >${icon(tool === "outline" ? iconNewArea : tool === "paint" ? iconPaint : tool === "erase" ? iconErase : iconMoveMap)}<span class="ms-btn__label">${label}</span></button>
      `;
      })}
      ${edit(draw.strokeCount === 0, iconUndo, handlers.t("undo", "Undo"), { type: "undo-draft" }, true)}
      ${edit(draw.redo.length === 0, iconRedo, handlers.t("redo", "Redo"), { type: "redo-draft" }, true)}
      ${edit(draw.circles.length === 0 && !draw.outline?.points.length, iconClear, handlers.t("v4_clear_drawing", "Clear"), { type: "clear-draft" })}
      ${brushTool}
      ${held ? html`<p class="ms-sr-only" id="draw-held-reason">${held}</p>` : nothing}
    </div>
  `;
};
