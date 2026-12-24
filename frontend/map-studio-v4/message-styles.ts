import { css } from "lit";

/**
 * Problems and warnings inside a page: a plain card whose icon alone carries the
 * colour. Never a tinted box or a coloured edge.
 */
export const messageStyles = css`
.problem, .notice {
--ms-local: var(--ms-surface-card);
padding: var(--ms-space-3) var(--ms-space-4);
border: 1px solid var(--ms-line);
border-radius: var(--ms-radius-md);
background: var(--ms-local);
color: var(--ms-text);
font: var(--ms-t-meta);
}
.problem, .notice:is([data-tone="warning"], [data-tone="error"]) { --icon: calc(var(--ms-space-4) + var(--ms-icon) + var(--ms-space-2)); position: relative; padding-inline-start: var(--icon); }
:is(.problem, .notice:is([data-tone="warning"], [data-tone="error"]))::before {
content: ""; position: absolute; inset-inline-start: var(--ms-space-4); inset-block-start: var(--ms-space-3); inline-size: var(--ms-icon); block-size: var(--ms-icon);
background: var(--ms-danger); forced-color-adjust: none;
mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M13 13h-2V7h2m0 10h-2v-2h2M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z'/%3E%3C/svg%3E") center / contain no-repeat;
}
.notice[data-tone="warning"]::before { background: var(--ms-warning); }
@media (forced-colors: active) { .problem, .notice { border-color: CanvasText; } }
`;
