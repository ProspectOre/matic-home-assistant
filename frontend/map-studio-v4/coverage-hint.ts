import { html, nothing } from "lit";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";

type Text = (key: string, fallback: string) => string;

/** One line on what the chosen vacuum coverage does, under its select. A mop has no coverage to choose. */
export const coverageHint = (t: Text, mode: CleaningMode | null, coverage: CoverageSetting | null) => {
  if (mode === "mop" || !coverage) return nothing;
  return html`<p class="ms-meta" data-coverage-hint aria-live="polite">${coverage === "quick"
    ? t("v4_coverage_quick_hint", "Quick makes a single fast pass.")
    : coverage === "standard" ? t("v4_coverage_optimal_hint", "Optimal crosses the floor both ways, for everyday cleaning.")
      : t("v4_coverage_heavy_hint", "Heavy duty is slower and stronger, for fine dirt worked into the floor.")}</p>`;
};
