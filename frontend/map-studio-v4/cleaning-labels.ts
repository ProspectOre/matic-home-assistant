import { CLEANING_MODES, type CleaningMode, type CoverageSetting } from "./backend-contracts";
import type { Translate } from "./plan-copy";

export const MODES: readonly CleaningMode[] = CLEANING_MODES;
export const COVERAGES: readonly CoverageSetting[] = ["quick", "standard", "heavy_duty"];

export const modeLabel = (t: Translate, mode: CleaningMode): string =>
  mode === "vacuum" ? t("vacuum", "Vacuum") : mode === "mop" ? t("mop", "Mop") : t("vacuum_and_mop", "Vacuum and mop");

export const coverageLabel = (t: Translate, value: CoverageSetting): string =>
  value === "quick" ? t("quick", "Quick") : value === "standard" ? t("standard", "Optimal") : t("heavy_duty", "Heavy duty");
