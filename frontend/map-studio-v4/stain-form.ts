import type { WorkspaceState } from "./contracts";
import { circleForm, type CircleDraft, type CircleFormActions, type Translate } from "./circle-form";
import type { MapPoint } from "./renderer-camera";

type StainKind = "dry" | "wet";
export type StainDraft = CircleDraft<StainKind>;

// The same limits as service_schemas.py, which has the last word.
const RADIUS = { min: .15, max: 1 };

export const newStain = ({ x, y }: MapPoint): StainDraft => ({ x, y, radius: .3, kind: "dry" });

/** The form that cleans one stain: which kind, how wide, and what stops it. */
export const stainForm = (state: WorkspaceState, t: Translate, draft: StainDraft, blocked: string | null, actions: CircleFormActions<StainKind>) =>
  circleForm({
    state, t, draft, limits: RADIUS, blocked,
    legend: t("v4_stain_kind", "Kind of stain"),
    choices: [
      { value: "dry", label: t("v4_stain_dry", "Dry stain"), note: t("v4_stain_dry_note", "Vacuums and mops the spot.") },
      { value: "wet", label: t("v4_stain_wet", "Wet spill"), note: t("v4_stain_wet_note", "Only mops, without vacuuming.") },
    ],
    confirm: t("v4_stain_clean", "Clean this spot"),
    ...actions,
  });
