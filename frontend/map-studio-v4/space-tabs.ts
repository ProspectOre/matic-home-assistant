import { html, nothing, type TemplateResult } from "lit";
import { icon, iconHistory, iconPlan, iconHome } from "./icons";
import type { Space } from "./spaces";

type Translate = (key: string, fallback: string) => string;

/**
 * The four spaces (DESIGN.md#one-map-four-tabs). A phone gets a tab bar of
 * buttons with the current one marked as the page; a wide screen gets a
 * segmented tab list under the Now bar. A tab adds no history entry of its
 * own: the browser's entries follow the place each space shows
 * (layer-history.ts), so browser Back pops within a space and leaves the panel
 * from a space's root. Robot settings belong to no space, so no tab is current
 * there (`current` is null) and every tab leads out of them.
 */
export const spaceTabs = (current: Space | null, narrow: boolean, t: Translate, open: (space: Space, launcher: EventTarget | null) => void): TemplateResult => {
  const spaces: readonly (readonly [Space, string, string])[] = [
    ["home", t("v4_space_home", "Home"), iconHome],
    ["plans", t("v4_space_plans", "Plans"), iconPlan],
    ["photos", t("v4_photos", "Photos"), "M3 3H21V21H3ZM5 5V17L10 11L13 14L16 10L19 14V5ZM7 8A1.5 1.5 0 1 0 10 8A1.5 1.5 0 1 0 7 8"],
    ["activity", t("v4_space_activity", "Activity"), iconHistory],
  ];
  const tabs = spaces.map(([space, name, glyph]) => html`<button
    class="ms-btn"
    type="button"
    role=${narrow ? nothing : "tab"}
    aria-selected=${narrow ? nothing : String(space === current)}
    aria-current=${narrow && space === current ? "page" : nothing}
    data-dialog-launcher="discardDraft"
    @click=${(event: Event) => open(space, event.currentTarget)}
  >${narrow ? icon(glyph) : nothing}<span>${name}</span></button>`);
  const label = t("v4_spaces", "Spaces");
  return narrow
    ? html`<nav class="ms-tabbar" aria-label=${label}>${tabs}</nav>`
    : html`<div class="space-tabs ms-cluster ms-segmented" role="tablist" aria-label=${label}>${tabs}</div>`;
};
