// Drawing a zone: the area drawing screen with a kind to choose, whose primary
// sends the shape to the robot instead of saving a custom area.
import { html, nothing } from "lit";
import type { MaticBackend } from "./backend";
import type { Localize, PrimaryAction, WorkspaceIntent, WorkspaceState, ZoneTask } from "./contracts";
import { icon, iconNoticeError } from "./icons";
import { translate } from "./localize";
import { rgba } from "./theme-probe";
import { addZone, refusal, ZONE_KINDS } from "./zone-editor";
import { isFloorZone, zoneNote, zoneStyle, ZONE_FILL_ALPHA } from "./zone-style";

type Translate = (key: string, fallback: string) => string;
type Reason = Pick<PrimaryAction, "reason" | "reasonKey">;

export interface ZoneHost {
  readonly state: WorkspaceState;
  readonly backend: MaticBackend | null;
  readonly localize?: Localize | undefined;
}

const NAMES: Readonly<Record<ZoneTask["kind"], readonly [string, string]>> = {
  no_go: ["v4_zone_choice_no_go", "No-go"],
  pass_through: ["v4_zone_choice_pass_through", "Pass-through"],
  carpet: ["v4_zone_choice_carpet", "Carpet"],
  hard_floor: ["v4_zone_choice_hard_floor", "Hard floor"],
};

const MAP_CHANGED = ["v4_zone_redraw_map_changed", "The map changed, so nothing was sent. Go back, tap the room and draw the zone again."] as const;

/** Opens the drawing screen for a zone on the map `mapKey` names. */
export const drawZone = (intent: (intent: WorkspaceIntent) => void, mapKey: string): void => {
  intent({ type: "open-workflow", workflow: "draw" });
  intent({ type: "patch-area-draft", patch: { zone: { kind: "no_go", mapKey }, dirty: false } });
};

/**
 * Sends the drawing once. It can't be changed meanwhile, but the person can
 * leave: the outcome is then a notice, and what they opened since is left alone.
 */
const send = async (host: ZoneHost, intent: (intent: WorkspaceIntent) => void): Promise<void> => {
  const { areaDraft: { zone }, draw: { circles, strokeCount, tool } } = host.state;
  const sending: ZoneTask = { kind: zone!.kind, mapKey: zone!.mapKey, busy: true };
  const patch = (next: ZoneTask): void => intent({ type: "patch-area-draft", patch: { zone: next, dirty: false } });
  intent({ type: "set-draw-tool", tool: "pan" });
  intent({ type: "mark-draft", strokeDelta: -strokeCount });
  patch(sending);
  const outcome = await addZone(host, sending, circles);
  const here = host.state.workflow === "draw" && host.state.areaDraft.zone === sending;
  if ("notice" in outcome) {
    // A zone that is there or may be there: drawing it again could make two.
    if (here) intent({ type: "discard-draft" });
    intent({ type: "set-notice", notice: outcome.notice });
    return;
  }
  const reason = outcome.refused === refusal("map_changed") ? MAP_CHANGED : outcome.refused;
  if (here) {
    patch({ kind: sending.kind, mapKey: sending.mapKey, refused: { reason, circles } });
    intent({ type: "mark-draft", strokeDelta: strokeCount });
    intent({ type: "set-draw-tool", tool });
  } else {
    intent({ type: "set-notice", notice: { tone: "error", key: "v4_zone_refused", fallback: "Your last zone edit didn't go through. {reason}",
      placeholders: { reason: translate(host.localize, ...reason) } } });
  }
};

/** "Add zone", with what it waits for. `held` is why the robot can't take a command now. */
export const zoneAction = (state: WorkspaceState, zone: ZoneTask, held: Reason | null): PrimaryAction => {
  const drawn = state.draw.circles.length > 0 && state.draw.outline?.closed !== false;
  const because = ([reasonKey, reason]: readonly [string, string]): Reason => ({ reasonKey, reason });
  const blocked = zone.busy ? because(["v4_zone_sending", "Waiting for the robot's map to show it…"])
    : zone.mapKey !== state.resources.entry?.mapSessionKey ? because(MAP_CHANGED)
      : held ?? (state.activity !== "docked" && !isFloorZone(zone.kind) ? because(refusal("zone_not_docked")!) : null);
  return { id: "add-zone", label: "Add zone", labelKey: "v4_zone_add_confirm", kind: "primary",
    enabled: drawn && !blocked, ...blocked, run: (host, intent) => void send(host, intent) };
};

/** What the zone does, and why the last try was refused until the drawing or the kind changes. */
export const zoneControls = (state: WorkspaceState, zone: ZoneTask, intent: (intent: WorkspaceIntent) => void, t: Translate) => {
  const refused = zone.refused?.circles === state.draw.circles ? zone.refused.reason : null;
  return html`<style>
    .zone-kinds { display: grid; gap: var(--ms-space-1); margin-block-end: var(--ms-space-2); }
    .wide .zone-kinds { margin: 0; }
    .zone-kinds p { margin: 0; }
    .zone-kinds .ms-segmented { display: grid; grid-template-columns: repeat(4, auto); }
    .zone-kinds .ms-btn { min-inline-size: 0; padding-inline: var(--ms-space-1); font: var(--ms-t-meta); flex-direction: column; gap: var(--ms-space-1); }
    .zone-kinds .swatch { inline-size: 1.25rem; block-size: 0.625rem; box-sizing: border-box; border: 1.5px solid; border-radius: 0.125rem; forced-color-adjust: none; }
    .zone-kinds .refused { display: flex; gap: var(--ms-space-2); }
    .zone-kinds .refused .ms-icon { flex: none; inline-size: 1.25rem; block-size: 1.25rem; color: var(--ms-danger); }
    .compact [data-detent="peek"] .zone-kinds { flex: none; margin: 0; }
    .compact [data-detent="peek"] .zone-kinds > .note { display: none; }
  </style>
  <div class="zone-kinds">
    <div class="ms-segmented" role="group" aria-label=${t("v4_zone_kind", "Kind of zone")}>${ZONE_KINDS.map((kind) => {
      const { colour, dashed } = zoneStyle(kind);
      // White has no edge of its own on a light panel.
      const edge = kind === "pass_through" ? "currentColor" : rgba(colour!, 1);
      return html`<button class="ms-btn" type="button" aria-pressed=${String(kind === zone.kind)} ?disabled=${zone.busy}
        @click=${() => intent({ type: "patch-area-draft", patch: { zone: { kind, mapKey: zone.mapKey }, dirty: false } })}
      ><span class="swatch" style=${`background:${rgba(colour!, ZONE_FILL_ALPHA)};border-color:${edge};border-style:${dashed ? "dashed" : "solid"}`}></span>${t(...NAMES[kind])}</button>`;
    })}</div>
    <p class="note ms-meta" aria-live="polite">${zoneNote(zone.kind, t)}</p>
    ${refused ? html`<p class="refused" role="alert">${icon(iconNoticeError)}<span>${t(...refused)}</span></p>` : nothing}
  </div>`;
};
