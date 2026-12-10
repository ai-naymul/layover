// Where is each train at time t? Timetable times come from GTFS (seconds after the trip's service-day midnight);
// live times are the feed's predictions in the snapshot the replay has reached. Stops the snapshot does not
// predict carry the nearest known delay forward. Trains the timetable does not know (the Green Line's ADDED
// trips) are placed from their live times alone.

export function buildTrips(data, stationOfStop) {
  return data.trips.map((t) => ({
    id: t.id, line: t.line, added: t.added, headsign: t.headsign, direction: t.direction,
    ev: t.events
      .map(([stop, seq, sa, sd]) => ({ stop, seq, station: stationOfStop(stop),
        schA: sa == null ? (sd == null ? null : t.mid + sd) : t.mid + sa,
        schD: sd == null ? (sa == null ? null : t.mid + sa) : t.mid + sd }))
      .filter((e) => e.station),
  }));
}

// apply one snapshot's predictions to every trip (called when the replay reaches a new snapshot)
export function setLive(trips, snapshot) {
  for (const trip of trips) {
    const live = new Map((snapshot.live[trip.id] || []).map(([s, a, d]) => [s, [a, d]]));
    trip.live = live.size > 0;
    let carry = null;
    const known = trip.ev.map((e) => {
      const p = live.get(e.stop);
      if (!p) return null;
      if (p[0] != null && e.schA != null) return p[0] - e.schA;
      if (p[1] != null && e.schD != null) return p[1] - e.schD;
      return null;
    });
    carry = known.find((v) => v != null) ?? 0;
    trip.ev.forEach((e, i) => {
      const p = live.get(e.stop);
      if (known[i] != null) carry = known[i];
      e.delay = trip.added ? 0 : carry;
      const a = p?.[0] ?? p?.[1] ?? (e.schA != null ? e.schA + carry : null);
      const d = p?.[1] ?? p?.[0] ?? (e.schD != null ? e.schD + carry : null);
      e.liveA = a; e.liveD = d != null && a != null ? Math.max(a, d) : d;
    });
    // keep times in stop order; drop events we cannot place in time
    trip.timed = trip.ev.filter((e) => e.liveA != null || e.schA != null);
    for (let i = 1; i < trip.timed.length; i++) {
      const p = trip.timed[i - 1], e = trip.timed[i];
      if (e.liveA != null && p.liveD != null && e.liveA < p.liveD) { e.liveA = p.liveD; e.liveD = Math.max(e.liveD ?? e.liveA, e.liveA); }
    }
    trip.liveEvents = trip.timed.filter((e) => e.liveA != null);
    trip.scheduleEvents = trip.timed.filter((e) => e.schA != null);
  }
}

// Returns null when the train is not in service at t, else the segment it is on.
export function trainAt(trip, t, useLive) {
  if (!useLive && trip.added) return null;                 // no timetable for these trains
  const ev = (useLive ? trip.liveEvents : trip.scheduleEvents)
    ?? (trip.timed || []).filter((e) => (useLive ? e.liveA != null : e.schA != null));
  if (ev.length < 2) return null;
  const A = (e) => (useLive ? e.liveA : e.schA);
  const D = (e) => (useLive ? e.liveD ?? e.liveA : e.schD ?? e.schA);
  const first = ev[0], last = ev.at(-1);
  if (t < A(first) - 40 || t > D(last) + 40) return null;
  const fade = Math.min(1, (t - (A(first) - 40)) / 40, (D(last) + 40 - t) / 40);
  if (t <= A(first)) return { from: first, to: first, p: 0, next: first, fade };
  let lo = 0, hi = ev.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (A(ev[m]) <= t) lo = m; else hi = m - 1;
  }
  const e = ev[lo];
  if (t <= D(e) || lo === ev.length - 1) return { from: e, to: e, p: 0, next: ev[lo + 1] ?? e, fade, dwell: true };
  const n = ev[lo + 1];
  const p = Math.min(1, (t - D(e)) / Math.max(1, A(n) - D(e)));
  return { from: e, to: n, p: p * p * (3 - 2 * p), next: n, fade };
}
