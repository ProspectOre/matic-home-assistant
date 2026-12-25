import { svg } from "lit";

/**
 * The robot from above, facing right, for a picture without the map's model.
 * One unit is a millimetre, with robot-model.ts's sizes and its origin.
 */
export const robotGlyph = svg`<g fill="#ecf0f2" stroke="#263238" stroke-width="14" stroke-linejoin="round">
  <rect x="105" y="-119" width="104" height="238" rx="24"></rect>
  <rect x="50" y="-49" width="70" height="98"></rect>
  <rect x="-197" y="-119" width="280" height="238" rx="40"></rect>
  <rect x="-184" y="-101" width="224" height="202" rx="32" fill="none" stroke="var(--ms-resolved-indicator, var(--ms-accent))"></rect>
</g>`;
