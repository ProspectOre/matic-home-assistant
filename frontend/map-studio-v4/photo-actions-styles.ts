import { css } from "lit";

/** Photos' controls: the buttons above the library, the saved routes and the check being built. */
export const actionStyles = css`
  :host { display:block; min-inline-size:0 }
  .stack, form, label { display:grid; gap:var(--ms-space-2); min-inline-size:0 }
  form { gap:var(--ms-space-3) }
  .row { display:flex; flex-wrap:wrap; align-items:center; gap:var(--ms-space-2) }
  .row > .grow { flex:1 1 8rem; min-inline-size:0 }
  .row > .ms-btn { flex:1 1 auto }
  .row > .compact { flex:none }
  .row > .browse { display:none }
  /* When the row is too narrow, Photo privacy moves down with Take photo, never alone. */
  .pair { display:flex; flex:1 1 auto; align-items:center; gap:var(--ms-space-2) }
  .pair > .take { flex:1 1 auto }
  .pair > .compact { flex:none }
  /* A short sheet hides the gallery below these controls. The side panel, 320px wide, shows it. */
  @media (orientation:landscape) and (max-height: 440px) {
    @container (min-width: 340px) { .row > .browse { display:inline-flex; min-block-size:var(--ms-control) } }
  }
  @media (min-height: 600px) {
    .footer { position:sticky; inset-block-end:0; background:color-mix(in srgb, var(--ms-surface-card) 95%, var(--ms-text)); padding-block:var(--ms-space-1); z-index:1 }
    input, textarea, summary, select { scroll-margin-block-end:4rem }
  }
  .adjust .tools { justify-content:end; gap:0 }
  .adjust .tools .keep { flex:1 1 auto; justify-content:start; padding-inline:.25rem; font-weight:var(--ms-w-medium) }
  .adjust .tool:disabled { border-color:transparent }
  .take { gap:.375rem }
  .take .ms-icon { inline-size:1.25rem }
  .confirm-delete { padding:.75rem; background:var(--ms-surface-card); border-radius:1rem }
  .name-tour { flex:1 1 100%; padding:.75rem; background:var(--ms-surface-card); border-radius:1rem }
  .name-tour input { inline-size:100%; min-block-size:var(--ms-control); border:1px solid var(--ms-line); border-radius:.625rem; padding:.625rem; background:var(--ms-surface-sunken) }
  .tour { inline-size:100%; max-inline-size:42rem; margin-inline:auto; gap:var(--ms-space-3) }
  .tour h3 { font:var(--ms-t-title) }
  h3[tabindex="-1"]:focus { outline:none }
  .tour .tool { padding:0; inline-size:var(--ms-control); background:transparent }
  .route { display:grid; gap:.25rem; margin:0; padding:0; list-style:none }
  .route:empty { display:none }
  .stop { gap:.25rem; flex-wrap:nowrap; padding-inline-start:.5rem; border-radius:.875rem; max-inline-size:100%; background:var(--ms-surface-card); font:var(--ms-t-body) }
  .stop .ms-select { inline-size:auto; max-inline-size:46%; min-block-size:var(--ms-control) }
  .stop .grow { flex:1 1 auto; display:flex; align-items:center; gap:.625rem; color:var(--ms-text); text-align:start }
  .stop .number { display:grid; place-items:center; flex:none; inline-size:1.5rem; block-size:1.5rem; border-radius:50%;
    background:var(--ms-accent); color:var(--ms-on-accent); font:var(--ms-t-meta); font-variant-numeric:tabular-nums }
  .stop .aim { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  .stop .compact { padding:0; inline-size:var(--ms-control); background:transparent }
  .stop .ms-icon { inline-size:1rem }
  .tour .picker { flex:1 1 auto; min-inline-size:0; max-inline-size:100%; position:relative }
  .picker select { inline-size:100%; min-block-size:var(--ms-control) }
  .tour summary { display:flex; align-items:center; justify-content:space-between; font:var(--ms-t-body); list-style:none }
  .tour summary::-webkit-details-marker { display:none }
  .tour details[open] summary .ms-icon { transform:rotate(180deg) }
  .tour:has(.adjust) > .adjust ~ * { display:none }
  .tour .footer { padding-block:var(--ms-space-2) }
  .tour .footer button { min-block-size:3.125rem; border-radius:1rem }
  .why { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  .notice { margin:0; padding:.75rem 1rem; border-radius:1rem; background:var(--ms-surface-card) }
  .notice.error { border-inline-start:.25rem solid var(--ms-danger) }
  @media (forced-colors: active) { .stop .number { background:Highlight; color:HighlightText } }
  p,h3 { margin:0; overflow-wrap:anywhere }
  h3 { font:var(--ms-t-body); font-weight:var(--ms-w-medium) }
  input,textarea,select { min-inline-size:0; max-inline-size:100%; font:inherit; color:inherit }
  textarea,input[type=number] { background:var(--ms-surface-card); border:1px solid var(--ms-line);
    padding:var(--ms-space-2); border-radius:var(--ms-radius-sm); min-block-size:var(--ms-control) }
  .check { display:flex; align-items:center; min-block-size:var(--ms-control) }
  .check input { inline-size:1.2rem; block-size:1.2rem; flex:none; accent-color:var(--ms-accent) }
  .ms-btn { white-space:normal; overflow-wrap:anywhere }
  .ms-btn:disabled { cursor:default }
  summary { min-block-size:var(--ms-control); padding-block:var(--ms-space-3); cursor:pointer }
  .row, .stack, form, .check { overflow-wrap:anywhere }
  .stack > .row > select.grow { inline-size: auto; min-block-size:var(--ms-control) }
`;
