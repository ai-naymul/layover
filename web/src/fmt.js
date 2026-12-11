// Time is always shown in Boston time, whatever the viewer's clock says.
export const TZ = 'America/New_York';

const parts = (ts) => Object.fromEntries(
  new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ts * 1000)).map((p) => [p.type, p.value]));

// GTFS timetable times are seconds after the service day's midnight; live times are POSIX.
export function serviceMidnight(ts) {
  const p = parts(ts);
  return ts - ((+p.hour % 24) * 3600 + +p.minute * 60 + +p.second);
}

export const hm = (ts) => new Date(ts * 1000).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
export const hms = (ts) => new Date(ts * 1000).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const day = (ts) => new Date(ts * 1000).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });

// 382 -> "6:22"
export const mss = (s) => {
  const v = Math.max(0, Math.round(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
};
// a duration, never confused with a clock time: 3 -> "3 s", 339 -> "5 min 39 s", 600 -> "10 min"
export const dur = (s) => {
  const v = Math.max(0, Math.round(s));
  if (v < 60) return `${v} s`;
  const m = Math.floor(v / 60), r = v % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
};
// 588 -> "10 min"
export const mins = (s) => `${Math.max(1, Math.round(s / 60))} min`;

export const listJoin = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
