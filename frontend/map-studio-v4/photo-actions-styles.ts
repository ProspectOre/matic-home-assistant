import { css } from "lit";

/** Photos' controls: the buttons above the library, the saved trips and the one being built. */
export const actionStyles = css`
  :host { display:block; min-inline-size:0 }
  .stack, form, label { display:grid; gap:var(--ms-space-2); min-inline-size:0 }
  form { gap:var(--ms-space-3) }
  .row { display:flex; flex-wrap:wrap; align-items:center; gap:var(--ms-space-2) }
  .row > .grow { flex:1 1 8rem; min-inline-size:0 }
  .row > .ms-btn { flex:1 1 auto }
  .row > .compact { flex:none }
  .row > .browse { display:none }
  /* A short sheet hides the gallery below these controls. The side panel, 320px wide, shows it. */
  @media (orientation:landscape) and (max-height: 440px) {
    @container (min-width: 340px) { .row > .browse { display:inline-flex; min-block-size:var(--ms-control) } }
  }
  @media (min-height: 600px) {
    .footer { position:sticky; inset-block-end:0; background:color-mix(in srgb, var(--ms-surface-card) 95%, var(--ms-text)); padding-block:var(--ms-space-1); z-index:1 }
    input, textarea, summary, select { scroll-margin-block-end:4rem }
  }
  .take { gap:.375rem }
  .take .ms-icon { inline-size:1.25rem }
  .confirm-delete { padding:.75rem; background:var(--ms-surface-card); border-radius:var(--ms-radius-md) }
  .name-tour { flex:1 1 100%; padding:.75rem; background:var(--ms-surface-card); border-radius:var(--ms-radius-md) }
  .name-tour input { inline-size:100%; min-block-size:var(--ms-control); border:1px solid var(--ms-line); border-radius:var(--ms-radius-sm); padding:.625rem; background:var(--ms-surface-sunken) }
  .tour { gap:var(--ms-space-3) }
  h3[tabindex="-1"]:focus { outline:none }
  .privacy-link { justify-self:start; gap:.5rem; padding-inline:.25rem; border-color:transparent; background:transparent; color:var(--ms-text-quiet) }
  .privacy-link .ms-icon { inline-size:1.125rem }
  .lead { font:var(--ms-t-body) }
  .pick { inline-size:100%; min-block-size:var(--ms-control) }
  .spots { display:grid; gap:.375rem; margin:0; padding:0; list-style:none }
  .spots li { border-radius:var(--ms-radius-md); background:var(--ms-surface-card) }
  .spots li.active { box-shadow:inset 0 0 0 2px var(--ms-accent) }
  .spot { display:flex; align-items:center }
  .spot .choose { flex:1 1 auto; min-inline-size:0; justify-content:start; gap:.625rem; border:0; background:transparent; color:var(--ms-text); font:var(--ms-t-body); text-align:start }
  .spots li.active .choose { font-weight:var(--ms-w-medium) }
  .spot .ms-btn:focus-visible { outline-offset:-5px }
  .spot .number { display:grid; place-items:center; flex:none; inline-size:1.5rem; block-size:1.5rem; border-radius:50%;
    background:var(--ms-accent); color:var(--ms-on-accent); font:var(--ms-t-meta); font-variant-numeric:tabular-nums }
  .spot .compact { flex:none; padding:0; inline-size:var(--ms-control); border:0; background:transparent; color:var(--ms-text-quiet) }
  .spot .compact .ms-icon { inline-size:1rem }
  .angle { display:grid; grid-template-columns:1fr 1fr; gap:var(--ms-space-2); padding:0 .75rem .75rem }
  .angle .ms-btn, .add { gap:.375rem }
  .angle .ms-icon, .add .ms-icon { inline-size:1.25rem }
  .add { justify-self:start; padding-inline:.5rem; border-color:transparent; background:transparent; color:var(--ms-accent); font-weight:var(--ms-w-medium) }
  .tour summary { display:flex; align-items:center; justify-content:space-between; font:var(--ms-t-body); list-style:none }
  .tour summary::-webkit-details-marker { display:none }
  .tour details[open] summary .ms-icon { transform:rotate(180deg) }
  .tour .footer { padding-block:var(--ms-space-2) }
  .why { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  .notice { margin:0 }
  @media (forced-colors: active) { .spot .number { background:Highlight; color:HighlightText } }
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
