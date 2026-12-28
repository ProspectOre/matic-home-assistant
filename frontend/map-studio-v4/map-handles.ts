// The elements over the map canvas that follow the pointer: the photo spot's
// handles and the floor hazard tip. One call from the canvas keeps the startup
// chunk small.
import { html } from "lit";
import { hazardTip, type TipContext } from "./hazard-tip";
import { photoHandles } from "./photo-handles";
import type { PhotoTap } from "./photo-route-marks";

export const mapHandles = (context: TipContext, press: (tap: PhotoTap) => void) => html`
  ${photoHandles(context.state, context.renderer, press, context.t)}
  ${hazardTip(context)}`;
