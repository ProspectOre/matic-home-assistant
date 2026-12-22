import { nothing } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import { HOME_SPACE_TAG, ROOMS_VIEW_TAG } from "./element-tags";
import { SpaceView } from "./space-view";
// The Rooms view; Home's other pieces render in the shell.
import "./rooms-view";

// Home's chunk: Rooms, and the pieces of Home the shell renders, which load
// with a shortcut, a clean's queue or Rooms.
export * from "./space-shell";
export { roomTapAnnouncement, roomsCancel, roomsSummary } from "./rooms-view";
export { HomeShortcutList } from "./home-shortcuts";
export { LiveQueuePanel } from "./queue-panel";

const roomsViewTag = unsafeStatic(ROOMS_VIEW_TAG);

/** Home's workflows the panel's body shows: Rooms. */
export class MaticHomeSpaceV4 extends SpaceView {
  protected override render() {
    if (this.state.workflow !== "rooms") return nothing;
    return this.resource(this.state.resources.plans, staticHtml`<${roomsViewTag}
      .state=${this.state}
      .localize=${this.localize}
    ></${roomsViewTag}>`, "rooms");
  }
}

if (!customElements.get(HOME_SPACE_TAG)) {
  customElements.define(HOME_SPACE_TAG, MaticHomeSpaceV4);
}
