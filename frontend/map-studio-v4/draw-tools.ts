import { mdiCircleOutline as iconBrush, mdiDeleteSweepOutline as iconClear, mdiEraser as iconErase, mdiCursorMove as iconMoveMap, mdiBrush as iconPaint, mdiRedo as iconRedo, mdiUndo as iconUndo } from "@mdi/js";
import { html, nothing, type TemplateResult } from "lit";

import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconNewArea } from "./icons";
import { heldReasonKey } from "./state";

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
  readonly t: (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>) => string;
}

const TOOLS = ["outline", "paint", "erase", "pan"] as const;

export const renderDrawTools = (
  state: WorkspaceState,
  handlers: DrawToolsHandlers,
): TemplateResult => {
  const { draw } = state;
  // Brush settings left open as the page widened would take the next Escape or Back.
  if (!handlers.openBrush && state.precisionOpen) queueMicrotask(() => handlers.intent({ type: "set-precision-open", value: false }));
  const brush = new Intl.NumberFormat(state.locale, { style: "unit", unit: "centimeter", unitDisplay: "short" }).format(Math.round(draw.brushMeters * 100));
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
