import { notice } from "./contracts";

// A failed catalog write can still report which operation needs retrying.
export const catalogActionNotices = {
  planSaveFailed: notice("error", "v4_notice_plan_save_failed", "Home Assistant can't confirm the plan was saved, so check your plans, then try again."),
  planDeleteFailed: notice("error", "v4_notice_plan_delete_failed", "Couldn't confirm deletion. Check Plans before trying again."),
  areaSaveFailed: notice("error", "v4_notice_area_save_failed", "Home Assistant can't confirm the area was saved, so try again."),
  areaDeleteFailed: notice("error", "v4_notice_area_delete_failed", "Home Assistant can't confirm the area was deleted, so try again."),
  resetMopFailed: notice("error", "v4_notice_reset_mop_failed", "Couldn't reset the mop count. Try again."),
  resetVacuumFailed: notice("error", "v4_notice_reset_vacuum_failed", "Couldn't reset the vacuum count. Try again."),
  resetScheduleFailed: notice("error", "v4_notice_reset_schedule_failed", "Couldn't reset progress. Try again."),
  labelsFailed: notice("error", "v4_labels_failed", "Home Assistant can't confirm that the robot labels its rooms again. Check the map in a minute, then try again."),
  settingFailed: notice("error", "v4_setting_failed", "Home Assistant can't confirm the setting change. Check the setting, then try again."),
  dailyLimitFailed: notice("error", "v4_daily_limit_save_failed", "Couldn't confirm the daily limit. Try again."),
  sharedScheduleDeleteFailed: notice("error", "v4_notice_shared_schedule_delete_failed", "Couldn't delete the shared routine. Reload plans and try again."),
} as const;
