import { css, unsafeCSS } from "lit";
import { iconNoticeError, iconNoticeInfo, iconNoticeSuccess, iconNoticeWarning } from "./icons";

// A tone's shape and color, for a message that a stylesheet marks.
const glyph = (path: string, color: string) => unsafeCSS(`background: ${color}; mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='${path}'/%3E%3C/svg%3E");`);
const error = glyph(iconNoticeError, "var(--ms-danger)");
// A notice the shell draws with its own icon keeps the shell's row layout.
const card = css`:is(.problem, .notice:not(:where(:has(> .ms-icon))))`;
const mark = css`content: ""; position: absolute; mask-size: contain; forced-color-adjust: none;`;

/**
 * Messages inside a page: a plain card with its tone's icon, what happened in
 * bold, then what to do and its button. The icon carries the color; the card has
 * no tint and no colored edge.
 */
export const messageStyles = css`
${card} {
--ms-local: var(--ms-surface-card);
display: block;
position: relative;
padding: var(--ms-space-3) var(--ms-space-4) var(--ms-space-3) calc(var(--ms-space-4) + 1.5rem + var(--ms-space-3));
border: 1px solid var(--ms-line);
border-radius: var(--ms-radius-md);
background: var(--ms-local);
color: var(--ms-text-quiet);
font: var(--ms-t-meta);
}
${card}:dir(rtl) { padding-inline: calc(var(--ms-space-4) + 1.5rem + var(--ms-space-3)) var(--ms-space-4); }
${card}::before { ${mark} inset-inline-start: var(--ms-space-4); inset-block-start: var(--ms-space-3); inline-size: 1.5rem; block-size: 1.5rem; ${glyph(iconNoticeInfo, "var(--ms-accent)")} }
.problem::before, ${card}[data-tone="error"]::before { ${error} }
${card}[data-tone="warning"]::before { ${glyph(iconNoticeWarning, "var(--ms-warning)")} }
${card}[data-tone="success"]::before { ${glyph(iconNoticeSuccess, "var(--ms-success)")} }
/* The icon a failed module draws for itself, for the shell before these rules load. */
.problem > .ms-icon { display: none; }
.problem { display: grid; gap: var(--ms-space-3); justify-items: start; }
.problem p { margin: 0; font-weight: inherit; }
.problem p:not(:has(strong)) { color: var(--ms-text); font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
${card} strong { display: block; color: var(--ms-text); font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
${card} strong + span { display: inline-block; margin-block-start: 0.125rem; }
@media (forced-colors: active) { ${card} { border-color: CanvasText; } }
`;

/** Why a form can't go on: one line beside a small error mark. */
export const alertStyles = css`
p[role="alert"]:not(.notice) { position: relative; padding-inline-start: 1.5rem; color: var(--ms-text); font: var(--ms-t-meta); }
p[role="alert"]:not(.notice)::before { ${mark} inset-inline-start: 0; inset-block-start: 0.0625rem; inline-size: 1.125rem; block-size: 1.125rem; ${error} }
`;
