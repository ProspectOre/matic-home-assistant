import { notice, type HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";

/** Loaded only when the command guard needs a fresh robot read. */
export async function readQuietMotion(entryId: string, read: (path: string) => Promise<unknown>): Promise<boolean> {
  const response = await read(`/api/matic_robot/motion_status/${encodeURIComponent(entryId)}`);
  return !!response && typeof response === "object" && "quiet" in response && response.quiet === true;
}

export function quietMotionStillCurrent(previous: HassProjection, current: HassProjection | null,
  state: WorkspaceStore["value"]): boolean {
  return current?.entryKey === previous.entryKey && current.userKey === previous.userKey
    && state.host.administrator && state.host.connected && state.host.robotConnected
    && state.resources.catalog.status === "ready" && state.coherence === "current"
    && (current.activity === "idle" || current.activity === "docked");
}


export async function settleStatusRecheck(store: WorkspaceStore, entryId: string | null,
  recheck: () => Promise<boolean>, disposed: () => boolean): Promise<void> {
  const state = store.value;
  if (disposed() || state.selection.entryId !== entryId || state.resources.catalog.status !== "ready"
    || !state.host.connected || !state.host.robotConnected
    || state.coherence !== "current" || state.command !== "failed") return;
  const recovered = await recheck();
  const current = store.value;
  if (disposed() || current.selection.entryId !== entryId || current.command !== "failed") return;
  if (recovered && !current.unconfirmedStart) {
    store.dispatch({ type: "result", command: "idle", notice: notice("info", "v4_notice_status_refreshed", "Status updated.") });
  } else {
    store.dispatch({ type: "result", notice: notice("warning", "v4_no_new_report", "No new robot status. Check the robot before sending another command.") });
  }
}
