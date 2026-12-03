import { notice } from "./contracts";

// A failed catalog write can still report which operation needs retrying.
export const catalogActionNotices = {
  repeatDailyLimit: notice("error", "v4_repeat_daily_limit", "A room has a daily clean limit. Choose rooms to start a clean that respects it."),
  planSaveFailed: notice("error", "v4_notice_plan_save_failed", "Home Assistant can't confirm the plan was saved, so check your plans, then try again."),
  planDeleteFailed: notice("error", "v4_notice_plan_delete_failed", "The plan wasn't deleted; try again."),
  areaSaveFailed: notice("error", "v4_notice_area_save_failed", "Home Assistant can't confirm the area was saved, so try again."),
  areaDeleteFailed: notice("error", "v4_notice_area_delete_failed", "Home Assistant can't confirm the area was deleted, so try again."),
  resetMopFailed: notice("error", "v4_notice_reset_mop_failed", "Mopping progress wasn't reset; try again."),
  resetVacuumFailed: notice("error", "v4_notice_reset_vacuum_failed", "Vacuum rotation progress wasn't reset; try again."),
  resetScheduleFailed: notice("error", "v4_notice_reset_schedule_failed", "Schedule progress wasn't reset; try again."),
  deepMopFailed: notice("error", "v4_deep_mop_failed", "Couldn't confirm double-pass mopping. Try again."),
  dailyLimitFailed: notice("error", "v4_daily_limit_save_failed", "The daily limit wasn't confirmed. Reload the rooms and try again."),
  sharedScheduleDeleteFailed: notice("error", "v4_notice_shared_schedule_delete_failed", "The shared schedule wasn't deleted; reload plans, then try again."),
} as const;
