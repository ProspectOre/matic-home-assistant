import { REFUSALS } from "./viewpoint-editor";

type Translate = (key: string, fallback: string) => string;

/** Why Home Assistant refused to save or start a saved route; undefined for any other reason. */
export function routeRefusal(t: Translate, key: string | undefined): string | undefined {
  switch (key) {
    case "photo_route_name_invalid": return t("v4_route_name_invalid", "Give the route a name of up to 64 characters.");
    case "photo_route_name_taken": return t("v4_route_name_taken", "Another route already has this name. Choose another name.");
    case "photo_route_limit": return t("v4_route_limit", "This robot has 20 routes. Delete one to save another.");
    case "photo_route_unknown": return t("v4_route_unknown", "This route was deleted, so the check didn't start.");
    case "photo_route_room_no_photo":
    case "photo_tour_room_blocked": return t("v4_route_blocked", "Photos are off in one of these rooms. Remove that stop, then save again.");
    case "photo_route_other_floor":
    case "viewpoint_other_floor": return t("v4_route_moved", "This route is on another floor. Carry the robot there before starting it.");
    case "photo_route_stop_gone":
    case "photo_tour_viewpoint_room_gone": return t("v4_route_stop_gone", "A stop is no longer on the map. Edit the route and choose another.");
    case "photo_route_map_unavailable":
    case "photo_tour_rooms_unavailable": return t("v4_route_map", "The robot's map is unavailable. Try again shortly.");
    case "photo_tour_viewpoint_in_no_go_zone": return t(...REFUSALS.viewpoint_in_no_go_zone!);
    default: return undefined;
  }
}

/**
 * Why a tour or a Take photo press failed, as state, consequence and next
 * step. A tour can fail before its first stop or after it has moved and saved
 * photos, so tour wording holds at either point. Take photo never mentions a
 * tour or the time between tours.
 */
export function photoReason(t: Translate, key: string | undefined, tour: boolean) {
  switch (key) {
    case "photo_tour_room_blocked": return t("v4_photo_blocked", "Photos are off in this room. Choose another room.");
    case "photo_tour_stopped": return t("v4_photo_stopped", "Check stopped. Any photos it took are saved below.");
    case "photo_tour_cooldown": return t("v4_photo_wait", "The last check was too recent, so this one didn't start. Wait for the time between checks to pass, then try again.");
  }
  if (!tour) {
    switch (key) {
      case "photo_tour_unreachable": return t("v4_snap_offline", "The robot is offline, so no photo was taken. Check its connection, then try again.");
      case "photo_tour_rooms_unavailable":
      case "photo_tour_room_unknown": return t("v4_snap_map", "The map or photo privacy changed, so no photo was taken. Check the current map and excluded rooms in Photo privacy.");
      default: return t("v4_snap_unconfirmed", "Home Assistant can't confirm the photo. Check the robot and the photos below before trying again.");
    }
  }
  switch (key) {
    case "photo_tour_running": return t("v4_photo_already_running", "A photo check is already running on this robot. Wait for it to finish before starting another.");
    case "photo_tour_timeout": return t("v4_photo_timeout", "The check reached its time limit. Check the robot and any photos below before starting another check.");
    case "viewpoint_other_floor": return t("v4_photo_other_floor", "A stop is on another floor. Choose a stop on this floor or move the robot to the right floor before trying again.");
    case "photo_tour_battery_unknown": return t("v4_photo_battery", "The robot hasn't reported its battery level, so the check didn't finish. Check the robot and any photos below, then try again in a minute.");
    case "photo_tour_no_arrival": return t("v4_photo_arrival", "The robot couldn't reach a stop, so the check ended there. Check its path or choose a different stop.");
    case "photo_tour_no_photo": return t("v4_photo_missing", "A photo didn't arrive, so the check ended. Check the photos below before starting another check.");
    case "photo_tour_unreachable": return t("v4_photo_offline", "The robot is offline, so the check didn't finish. Check its connection and any photos below, then try again.");
    case "photo_tour_not_opted_in": return t("v4_photo_off", "Photo checks are off. Turn them on, and choose any rooms to leave out.");
    case "photo_tour_low_battery": return t("v4_photo_charge", "The battery is below 20%, so the check didn't finish. Charge the robot and check any photos below, then try again.");
    case "photo_tour_schedule_conflict": return t("v4_photo_conflict", "A scheduled clean starts soon, so the check didn't finish. Check any photos below, then try again after the clean.");
    case "photo_tour_robot_busy": return t("v4_photo_busy", "The robot is busy with another task, so the check didn't finish. Check any photos below, then try again when the task ends.");
    case "photo_tour_ai_failed":
    case "photo_tour_ai_unavailable": return t("v4_photo_ai_failed", "No answer received. Check the AI task in Home Assistant. Any saved photos are below.");
    case "photo_tour_viewpoint_in_no_go_zone": return t(...REFUSALS.viewpoint_in_no_go_zone!);
    case "photo_tour_zones_unavailable": return t(...REFUSALS.viewpoint_zones_unavailable!);
    case "photo_tour_viewpoint_room_gone": return t("v4_camera_moved", "This spot is outside the room. Move the camera or choose Automatic.");
    case "photo_tour_rooms_unavailable":
    case "photo_tour_room_unknown": return t("v4_photo_map", "The map or photo privacy changed, so the check didn't finish. Check the current map, excluded rooms in Photo privacy and any photos below.");
    default: return routeRefusal(t, key) ?? t("v4_photo_unconfirmed", "Home Assistant can't confirm how the check ended. Check the robot and the photos below before trying again.");
  }
}
