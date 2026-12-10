// How often a forecast this far ahead was wrong by more than a margin. `cal` is web/src/calibration.json, measured
// by eval/calibrate.mjs on the recorded weekday morning after the demo hour. Shared by the app and eval/holds.mjs.
export function risk(cal, leadSeconds, margin) {
  const lead = leadSeconds / 60;
  const b = cal.buckets.find(({ lead_min: [lo, hi] }) => lead >= lo && lead < hi) ?? cal.buckets[cal.buckets.length - 1];
  const i = b.later_by.findIndex((x) => x > margin);
  return i < 0 ? 0.05 : 1 - b.pct[i] / 100 + 0.05;              // share later by more than `margin`, at 5-point resolution
}
