import { html } from "lit";
import type { HomeRootHost } from "./home-root";
import { homeState, minutesLeft, showsLiveClean, type StatusPresentation } from "./shell-presentation";

/** One canonical progress reading alongside the phase, room and run controls. */
export const withLiveProgress = (
  state: HomeRootHost["state"], status: StatusPresentation, t: HomeRootHost["t"],
): StatusPresentation => {
  const charging = state.activity === "recharging";
  if (!showsLiveClean(state) || !["cleaning", "paused", "recharging"].includes(state.activity)
    || state.smartStop || (!charging && state.coherence !== "current")) return status;
  const percent = charging ? state.batteryPercent : state.robotRun?.percent ?? null;
  const minutes = charging ? null : minutesLeft(state);
  // Use the same complete overall reading as the status line. A lone estimate
  // or a transient 100% during cleaning must not look like confirmed progress.
  if (percent === null || (!charging && (percent >= 100 || minutes === null))) return status;
  const value = t("v4_live_percent", "{percent}%", { percent });
  const left = minutes === null ? "" : t("v4_live_time_left", "About {minutes} min left", { minutes });
  return { ...status, meter: {
    value: percent,
    label: charging ? t("v4_live_battery", "Battery") : t("v4_live_progress", "Run progress"),
    text: [value, left].filter(Boolean).join(", "),
  } };
};

/** Why Home's shortcuts wait while a clean is under way; their buttons point here. */
export const liveCleanReason = (host: HomeRootHost) => html`<p class="ms-meta live-reason" id="home-reason">${homeState(host.state) === "paused"
  ? host.t("v4_home_paused_detail", "Resume or stop this clean before starting a new one.")
  : host.t("v4_home_busy_detail", "You can start a new clean when it's done.")}</p>`;
