# Pre-registration: the weekday evaluation

This file was committed, and the git tag `prereg-weekday` pushed, before the capture of the MBTA's Monday
7 December 2026 service day began. Evidence of order: the tag's commit time on GitHub, and the first timestamp
in that capture's `manifest.jsonl`, which is published with the result.

**Amendment, 9 December 2026, committed before the new capture began.** The Monday 7 December capture was never
started: the builder forgot to run it, so no Monday data exists. The weekday is now **Wednesday 9 December 2026**,
captured by the same `core/capture.py` from about 8:25 AM to about 12:25 AM Boston time (16 hours). That misses most
of the morning rush (it starts at its tail) and keeps the evening rush. Nothing else changes: the rules, the primary
and secondary results and the success criteria below stand as written, and the rule files are byte-identical to tag
`prereg-weekday` (`git diff prereg-weekday -- eval/benchlib.py eval/freeze.py core/feed.py core/gtfs.py
core/capture.py` is empty). Evidence of order: this commit and the tag `prereg-weekday-wed` on GitHub, and the first
timestamp in the Wednesday capture's `manifest.jsonl`. Where the text below says Monday 7 December, read Wednesday
9 December with this capture window.

**Second amendment, 10 December 2026, committed before the weekday result was computed.** The Wednesday capture
stopped at 12:32 PM Boston time, when the recording laptop lost its network connection; it was not restarted. The
weekday data is therefore 8:22 AM to 12:32 PM Boston time on Wednesday 9 December (484 trip-update snapshots, one
gap from 11:04 to 11:07 AM), which gives 20 prediction windows from 8:22 to about 11:42 AM under the frozen rules: the
tail of the morning peak and midday, no evening rush. The capture was frozen with `eval/freeze.py --split test`
(`data/bench/weekday-2026-12-09.json.gz`) before this amendment, without scoring. Rules, results reported and success
criteria are unchanged.

Why: the 5 December benchmark (`data/bench/saturday-2026-12-05.json.gz`) splits one Saturday into a dev half and
a test half, but an earlier gate script had already looked at the whole day before that split was frozen. So it
is a retrospective split, not a clean held-out test. The weekday is the clean test.

## Frozen rules

Scored with these files exactly as they are at tag `prereg-weekday`: `eval/benchlib.py`, `eval/freeze.py`,
`core/feed.py`, `core/gtfs.py`, `core/capture.py`. If any of them changes before the weekday result is
published, the published result is computed at the tag and any later rule is reported separately, labelled.

- **Capture:** `core/capture.py` from about 5 AM to about 11 PM Boston time on Mon 7 Dec 2026: raw trip
  updates every 30 s, vehicle positions every 10 s, alerts every 5 min, and the timetable zip in force that day.
- **Scope:** subway, light rail and commuter rail trips whose realtime trip id is in that day's timetable.
  Transfers are the timetable's possible transfers (`transfers.txt` types 0, 1, 2). Rail trips the timetable does
  not know (the Green Line's ADDED trips) are counted by route and reported, not scored.
- **Windows:** one snapshot every 10 minutes from the first until 50 minutes before the last. All are test.
- **Connection:** a feeder and a connecting train of a different route, joined by at least one transfer route
  that works on the timetable within 30 minutes. It is **missed** only if every route between the two trains
  misses (arrival + walk later than departure).
- **Horizon:** the connecting train's live predicted departure minus the prediction time; headline 3 to 20 min.

## Primary result, stated in advance

F1, precision and recall of Layover's rule (both trains' live predictions, walk times from the TRANSFER edges),
scoring **each (feeder, connector) pair once**, at the first window in which it is a candidate in the horizon,
with truth **observed from vehicle positions** (both legs' times observed; pairs without observed truth are
excluded and counted). 95% interval: bootstrap over late (feeder) trains, 1,000 resamples, seed 0.

**Co-primary:** the same with truth = the feed's final word (each stop's last predicted time), which is the
truth the Saturday result uses.

## Secondary, all reported whatever they show

- accuracy by horizon: 3-5, 5-10, 10-15, 15-20, 20-30, 30-45, 45-60 minutes
- accuracy by predicted margin: under 60 s, 60 to 300 s, 300 s and over
- commuter-rail connections on their own
- every baseline in `METHODS`, each with a paired 95% interval of its F1 gap, clustered by feeder train
- per-window scoring, as on Saturday, for continuity
- how often final-word truth and observed truth agree
- coverage: windows, trips, unmatched rail trips by route, share of pairs with observed truth

## Success criteria (met or unmet, both published)

1. Layover's primary F1 is at least 0.70.
2. Layover beats "feeder delay only" on primary F1, with the paired 95% interval of the gap above zero.
3. Layover beats "both live, one walk time" on primary F1. Reported with its interval whether or not that
   interval excludes zero.
4. Observed truth agrees with final-word truth on at least 90% of pairs where both exist.

## The Saturday reference

Saturday's test half under these rules (pair once, final-word truth): F1 0.805, 95% interval 0.767 to 0.838,
1,984 pairs, 368 missed; commuter-rail pairs F1 0.847. Saturday has no vehicle positions, so it has no observed
truth.

## Protocol note, 11 December 2026 (after the result; the reported result is unchanged)

A reviewer found two places where the scoring code is stricter or looser than the words above. Neither changes the
reported result; both are now measured in [`PROTOCOL.md`](PROTOCOL.md), generated by `eval/protocol.py`, which
leaves the frozen scorer untouched.

1. *First window.* The words say each pair is scored at the first window in which it is a candidate. The code marks a
   pair as seen only once usable truth exists, so 17 pairs whose first candidate window had no usable truth were scored
   at a later window. Scoring strictly at the first candidate window (dropping those 17) gives 9,239 connections and
   F1 0.872 (0.849 to 0.890), against the reported 9,256 and 0.872 (0.850 to 0.890).
2. *Partial routes.* A pair whose routes are only partly observed is still scored when a route with known times
   proves the connection was made. `WEEKDAY.md` describes the excluded pairs as those without usable truth; pairs
   settled by one known feasible route are included.

The amendment above says the 20 windows run "from 8:22 to about 11:42 AM". `WEEKDAY.md` lists window start times:
8:22 AM and every 10 minutes after, the last starting at 11:32 AM, which ends at 11:42 AM. Both describe the same
20 windows.

