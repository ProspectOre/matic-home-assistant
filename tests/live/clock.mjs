// A daily limit needs the whole clean on one local day. Start between
// 06:00 and 18:00 in a fixed offset zone and let both clocks run normally.
export function liveTimeZone(start) {
  const hour = start.getUTCHours();
  return hour >= 6 && hour < 18 ? "UTC" : "Etc/GMT-12";
}
