// Maps the scrubber (0 to 1) onto real time, compressing dead time such as
// overnights so the whole offsite plays in a fixed number of seconds.
import { stateAt, playbackRange } from './model.js';
import { dayKey } from './time.js';

const MIN = 60000;
const GAP_SHARE = 0.02; // each compressed gap takes 2% of the bar

export function buildTimeline(data) {
  const range = playbackRange(data);
  const last = stateAt(data, Infinity);
  // Busy windows: the whole arrival stretch, then each day's events with a margin.
  const first = stateAt(data, -Infinity);
  const windows = [[range.start, Math.max(...last.arrivals.map((t) => t.checkedIn)) + 30 * MIN]];
  // Each trip home, as first planned and as finally changed: from just before the car to just after departure.
  for (const t of [...first.homeward, ...last.homeward]) windows.push([t.carDepart - 20 * MIN, (t.estDepart ?? t.schedDepart) + 20 * MIN]);
  const byDay = new Map();
  for (const e of [...data.events, ...last.events]) {
    const key = dayKey(e.start, e.timeZone);
    const w = byDay.get(key) ?? [Infinity, -Infinity];
    byDay.set(key, [Math.min(w[0], e.start - 45 * MIN), Math.max(w[1], e.end + 45 * MIN)]);
  }
  windows.push(...byDay.values());
  windows.sort((a, b) => a[0] - b[0]);
  const busy = [];
  for (const w of windows) {
    const prev = busy[busy.length - 1];
    if (prev && w[0] <= prev[1]) prev[1] = Math.max(prev[1], w[1]);
    else busy.push([Math.max(w[0], range.start), w[1]]);
  }
  busy[busy.length - 1][1] = Math.max(busy[busy.length - 1][1], range.end);
  const gaps = busy.length - 1;
  const busyTotal = busy.reduce((sum, w) => sum + (w[1] - w[0]), 0);
  const busyShare = 1 - gaps * GAP_SHARE;
  // Segments in order, each with a time span and a share of the bar.
  const segs = [];
  let u = 0;
  busy.forEach((w, i) => {
    const share = ((w[1] - w[0]) / busyTotal) * busyShare;
    segs.push({ t0: w[0], t1: w[1], u0: u, u1: u + share });
    u += share;
    if (i < gaps) { segs.push({ t0: w[1], t1: busy[i + 1][0], u0: u, u1: u + GAP_SHARE }); u += GAP_SHARE; }
  });
  segs[segs.length - 1].u1 = 1;
  const start = segs[0].t0;
  const end = segs[segs.length - 1].t1;
  return {
    start, end, segs,
    toTime(x) {
      const v = Math.min(1, Math.max(0, x));
      const s = segs.find((g) => v <= g.u1) ?? segs[segs.length - 1];
      return s.t0 + ((v - s.u0) / (s.u1 - s.u0 || 1)) * (s.t1 - s.t0);
    },
    toBar(t) {
      const v = Math.min(end, Math.max(start, t));
      const s = segs.find((g) => v <= g.t1) ?? segs[segs.length - 1];
      return s.u0 + ((v - s.t0) / (s.t1 - s.t0 || 1)) * (s.u1 - s.u0);
    },
  };
}
