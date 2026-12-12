// Pure logic over OffsiteData. No DOM, no fetch, no clock: every answer is a
// function of the data and a playhead time t (epoch milliseconds).
import { fmtTime, fmtDay, hhmm, hoursAhead, aheadWords, durationWords, dayKey } from './time.js';
import { serializeICS, icsFilename } from './ics.js';

const MIN = 60000;
const HOUR = 3600000;

// ---------- state at a moment ----------
// Base data plus every change with at <= t. States depend only on how many
// changes have been applied, so they are built once each and reused.
const stateCache = new WeakMap();

export function stateAt(data, t) {
  let n = 0;
  while (n < data.changes.length && data.changes[n].at <= t) n++;
  let cache = stateCache.get(data);
  if (!cache) { cache = []; stateCache.set(data, cache); }
  if (!cache[n]) cache[n] = buildState(data, n);
  return cache[n];
}

function buildState(data, n) {
  const copy = (list) => list.map((x) => ({ ...x }));
  const s = {
    config: data.config, venues: data.venues, meta: data.meta, changes: data.changes,
    people: copy(data.people), events: copy(data.events), attendance: copy(data.attendance),
    travel: copy(data.travel), cars: copy(data.cars),
    applied: data.changes.slice(0, n),
  };
  s.person = new Map(s.people.map((x) => [x.id, x]));
  s.venue = new Map(s.venues.map((x) => [x.id, x]));
  s.event = new Map(s.events.map((x) => [x.id, x]));
  s.car = new Map(s.cars.map((x) => [x.id, x]));
  s.travelById = new Map(s.travel.map((x) => [x.id, x]));
  // A person has one arrival and at most one trip home.
  s.arrivals = s.travel.filter((x) => x.direction !== 'depart');
  s.homeward = s.travel.filter((x) => x.direction === 'depart');
  s.travelOf = new Map(s.arrivals.map((x) => [x.personId, x]));
  s.homeOf = new Map(s.homeward.map((x) => [x.personId, x]));
  const find = {
    person: (id) => s.person.get(id), event: (id) => s.event.get(id), travel: (id) => s.travelById.get(id),
    car: (id) => s.car.get(id), attendance: (id) => s.attendance.find((a) => `${a.eventId}|${a.personId}` === id),
  };
  // edits: "entity:id" -> { count, fields: { prop: { original, change } } }
  s.edits = new Map();
  for (const c of s.applied) {
    const record = find[c.entity]?.(c.entityId);
    if (!record) continue;
    const key = `${c.entity}:${c.entityId}`;
    const e = s.edits.get(key) ?? { count: 0, fields: {} };
    if (!(c.prop in e.fields)) e.fields[c.prop] = { original: record[c.prop] };
    e.fields[c.prop].change = c;
    e.count++;
    s.edits.set(key, e);
    record[c.prop] = c.value;
  }
  return s;
}

export const editsOf = (state, entity, id) => state.edits.get(`${entity}:${id}`) ?? { count: 0, fields: {} };
export const departOf = (tr) => tr.estDepart ?? tr.schedDepart;
export const arriveOf = (tr) => tr.estArrive ?? tr.schedArrive;
const attending = (a) => a.response === 'accepted' || a.response === 'tentative';
const liveEvents = (s) => s.events.filter((e) => e.status !== 'cancelled');

// The first departure for Washington to the end of the last event, or to the
// last departure for home if there are trips home, over every version of the plan.
export function playbackRange(data) {
  const first = stateAt(data, -Infinity);
  const last = stateAt(data, Infinity);
  return {
    start: Math.min(...first.arrivals.map((t) => t.schedDepart)),
    end: Math.max(...data.events.map((e) => e.end), ...last.events.map((e) => e.end), ...[...first.homeward, ...last.homeward].map((t) => departOf(t) + 20 * MIN)),
  };
}

// ---------- positions ----------
export const BULGE = { flight: 0.22, train: 0.1, car: 0.08 };
const BULGE_CAP = { flight: 16, train: 0.5, car: 0.01 };

// A point along a schematic curve from a to b (p from 0 to 1). The curve
// always bows north, and bows more for flights. It is not a great-circle route.
export function arcPoint(a, b, p, mode = 'flight') {
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const len = Math.hypot(dx, dy) || 1;
  let px = -dy / len;
  let py = dx / len;
  if (py < 0) { px = -px; py = -py; }
  const offset = Math.min(len * (BULGE[mode] ?? 0), BULGE_CAP[mode] ?? 0);
  const cx = (a.lng + b.lng) / 2 + px * offset * 2;
  const cy = Math.max(-80, Math.min(84, (a.lat + b.lat) / 2 + py * offset * 2));
  const q = 1 - p;
  return { lat: q * q * a.lat + 2 * q * p * cy + p * p * b.lat, lng: q * q * a.lng + 2 * q * p * cx + p * p * b.lng };
}

const MOVE = 20 * MIN; // time allowed to get between two DC venues

// Per person: an ordered list of moves. Between moves the person is at the
// place the last move ended.
function tracksOf(state) {
  if (state.tracks) return state.tracks;
  const tracks = new Map();
  for (const p of state.people) {
    const tr = state.travelOf.get(p.id);
    if (!tr) continue;
    const hotel = p.hotelVenueId ?? tr.toVenueId;
    const moves = [
      { t0: departOf(tr), t1: arriveOf(tr), from: tr.fromVenueId, to: tr.toVenueId, mode: tr.mode, late: tr.estArrive !== null && tr.estArrive > tr.schedArrive },
      { t0: tr.carDepart, t1: tr.checkedIn, from: tr.toVenueId, to: hotel, mode: 'car' },
    ];
    let at = hotel;
    let free = tr.checkedIn;
    const mine = liveEvents(state)
      .filter((e) => state.attendance.some((a) => a.eventId === e.id && a.personId === p.id && attending(a)))
      .sort((a, b) => a.start - b.start);
    const go = (to, leave, arrive) => { if (to !== at) moves.push({ t0: leave, t1: arrive, from: at, to, mode: 'car' }); at = to; };
    for (const e of mine) {
      if (at !== hotel && e.start - free > 2 * HOUR) { go(hotel, free + 10 * MIN, free + 10 * MIN + MOVE); free += 10 * MIN + MOVE; }
      const arrive = e.venueId === at ? Math.max(e.start, free) : Math.max(e.start, free + MOVE);
      if (arrive > e.end - 5 * MIN) continue; // cannot make this one
      go(e.venueId, Math.max(free, arrive - MOVE), arrive);
      free = e.end;
    }
    go(hotel, free + 10 * MIN, free + 10 * MIN + MOVE);
    // The way home: a car from the hotel, then the flight or train out.
    const home = state.homeOf.get(p.id);
    if (home) {
      moves.push({ t0: home.carDepart, t1: home.carArrive, from: hotel, to: home.fromVenueId, mode: 'car' });
      moves.push({ t0: departOf(home), t1: arriveOf(home), from: home.fromVenueId, to: home.toVenueId, mode: home.mode, out: true, late: home.estDepart !== null && home.estDepart > home.schedDepart });
    }
    tracks.set(p.id, { origin: tr.fromVenueId, moves });
  }
  state.tracks = tracks;
  return tracks;
}

// ---------- the city frame ----------
// The map stays on the destination city. A venue is "in the frame" when it is
// one of the city venues or an arrival point within FRAME_KM of their centre
// (DCA and Union Station are; IAD and BWI are not).
const RAD = Math.PI / 180;
const FRAME_KM = 10;
const APPROACH = 25 * MIN; // how long before the end of a leg someone leaves the edge
const frameCache = new WeakMap();

export function distanceKm(a, b) {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lng - a.lng) * RAD) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// Compass bearing (0 = north, 90 = east) at which a great-circle route leaves
// "from" for "to". This is the direction a traveler really comes from, which on
// a long flight is not the direction a flat map suggests.
export function bearing(from, to) {
  const dl = (to.lng - from.lng) * RAD;
  const y = Math.sin(dl) * Math.cos(to.lat * RAD);
  const x = Math.cos(from.lat * RAD) * Math.sin(to.lat * RAD) - Math.sin(from.lat * RAD) * Math.cos(to.lat * RAD) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

export function cityFrame(data) {
  let frame = frameCache.get(data);
  if (frame) return frame;
  const city = data.venues.filter((v) => v.type !== 'origin' && v.type !== 'arrival');
  const center = { lat: city.reduce((n, v) => n + v.lat, 0) / city.length, lng: city.reduce((n, v) => n + v.lng, 0) / city.length };
  const inside = data.venues.filter((v) => v.type !== 'origin' && (v.type !== 'arrival' || distanceKm(center, v) <= FRAME_KM));
  frame = {
    center, venueIds: new Set(inside.map((v) => v.id)),
    south: Math.min(...inside.map((v) => v.lat)), north: Math.max(...inside.map((v) => v.lat)),
    west: Math.min(...inside.map((v) => v.lng)), east: Math.max(...inside.map((v) => v.lng)),
  };
  frameCache.set(data, frame);
  return frame;
}

const ease = (p) => p * p * (3 - 2 * p);
const turn = (a, b, p) => (a + ((((b - a) % 360) + 540) % 360 - 180) * p + 360) % 360;
const groupOf = (m) => `${m.mode}|${m.from}|${m.to}|${m.t1}`;

// Where everyone is at time t, derived only from the schedule.
//  - In the frame: a real lat/lng, at a venue or moving between two.
//  - edge: true: not in the frame yet. The person waits on the map edge at
//    "bearing", with the mode and end time of the leg they are on or next take.
//  - enter: on the way in. The map draws them between the edge (at
//    enter.bearing) and the venue at lat/lng, enter.p of the way along.
//  - exit: on the way out, the same in reverse: from the venue at lat/lng
//    to the edge at exit.bearing.
//  - gone: left for home. Nothing is drawn.
export function positionsAt(data, t) {
  const state = stateAt(data, t);
  const frame = cityFrame(data);
  const inside = (id) => frame.venueIds.has(id);
  const bear = (id) => bearing(frame.center, state.venue.get(id));
  const out = [];
  for (const [personId, track] of tracksOf(state)) {
    let place = track.origin;
    let moving = null;
    let next = null;
    for (const m of track.moves) {
      if (t >= m.t1) place = m.to;
      else if (t >= m.t0) { moving = m; break; } else { next = m; break; }
    }
    const leg = moving ?? next;
    const row = {
      personId, lat: null, lng: null, venueId: null, moving: Boolean(moving), mode: moving?.mode ?? null, progress: null,
      fromVenueId: moving?.from ?? null, toVenueId: moving?.to ?? null,
      edge: false, bearing: null, enter: null, exit: null, gone: false, outbound: Boolean(leg?.out),
      nextMode: leg?.mode ?? null, eta: leg ? (leg.out ? leg.t0 : leg.t1) : null, late: Boolean(leg?.late), group: leg ? groupOf(leg) : null,
    };
    if (moving) {
      const raw = (t - moving.t0) / (moving.t1 - moving.t0 || 1);
      row.progress = raw;
      const to = state.venue.get(moving.to);
      const window = Math.min(APPROACH, (moving.t1 - moving.t0) / 2);
      if (inside(moving.from) && inside(moving.to)) {
        Object.assign(row, arcPoint(state.venue.get(moving.from), to, moving.mode === 'car' ? ease(raw) : raw, moving.mode));
      } else if (inside(moving.from)) {
        // Leaving the frame: out to the edge, then (in a car) wait there, or (on a flight or train home) gone.
        const from = state.venue.get(moving.from);
        const p = (t - moving.t0) / window;
        row.lat = from.lat; row.lng = from.lng;
        if (p < 1) row.exit = { bearing: bear(moving.to), p: ease(p) };
        else if (moving.out) row.gone = true;
        else { row.edge = true; row.bearing = bear(moving.to); }
      } else if (moving.out) {
        row.lat = to.lat; row.lng = to.lng; row.gone = true; // took off from an airport outside the frame
      } else {
        const p = t < moving.t1 - window ? null : ease((t - (moving.t1 - window)) / window);
        row.lat = to.lat; row.lng = to.lng;
        if (p === null) { row.edge = true; row.bearing = bear(moving.from); }
        else if (inside(moving.to)) row.enter = { bearing: bear(moving.from), p };
        else { row.edge = true; row.bearing = turn(bear(moving.from), bear(moving.to), p); }
      }
    } else {
      const v = state.venue.get(place);
      row.lat = v.lat; row.lng = v.lng; row.venueId = place;
      if (track.moves.some((m) => m.out && t >= m.t1)) row.gone = true; // home again
      else if (!inside(place)) { row.edge = true; row.bearing = bear(place); }
    }
    out.push(row);
  }
  return out;
}

// ---------- host: arrivals board ----------
const STATUS_ORDER = ['landed', 'enroute', 'transit', 'scheduled', 'checkedin'];

export function arrivalsBoard(data, t) {
  const s = stateAt(data, t);
  const rows = s.arrivals.map((tr) => {
    const depart = departOf(tr);
    const arrive = arriveOf(tr);
    const train = tr.mode === 'train';
    let status = 'checkedin';
    if (t < depart) status = 'scheduled';
    else if (t < arrive) status = 'transit';
    else if (t < tr.carDepart) status = 'landed';
    else if (t < tr.checkedIn) status = 'enroute';
    const label = { scheduled: 'Scheduled', transit: train ? 'On the train' : 'In the air', landed: train ? 'Arrived' : 'Landed', enroute: 'En route', checkedin: 'Checked in' }[status];
    const delayMin = tr.estArrive === null ? 0 : Math.round((tr.estArrive - tr.schedArrive) / MIN);
    return {
      personId: tr.personId, person: s.person.get(tr.personId), travel: tr, status, label,
      from: s.venue.get(tr.fromVenueId), to: s.venue.get(tr.toVenueId), car: s.car.get(tr.carId) ?? null,
      hotel: s.venue.get(s.person.get(tr.personId)?.hotelVenueId) ?? null,
      depart, eta: arrive, schedArrive: tr.schedArrive, delayMin, delayed: delayMin >= s.config.delayThresholdMin,
      carDepart: tr.carDepart, checkedIn: tr.checkedIn,
    };
  });
  rows.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.eta - b.eta);
  const groups = STATUS_ORDER.map((status) => ({ status, label: rows.find((r) => r.status === status)?.label ?? '', rows: rows.filter((r) => r.status === status) })).filter((g) => g.rows.length);
  // "In the air" and "On the train" share one group.
  for (const g of groups) if (g.status === 'transit') g.label = 'In transit';
  for (const g of groups) if (g.status === 'landed') g.label = 'Landed, waiting for a car';
  return { rows, groups };
}

// ---------- host: departures board ----------
// The least time allowed between the car reaching the airport or station and
// departure. A trip counts as international when the far end is not in the
// United States (read from the venue's city text, which ends with the country).
export function tightNeed(s, tr) {
  if (tr.mode === 'train') return s.config.tightRunTrainMin * MIN;
  const far = s.venue.get(tr.toVenueId);
  return (/United States$/.test(far?.city ?? '') ? s.config.tightRunDomesticMin : s.config.tightRunInternationalMin) * MIN;
}

const HOME_ORDER = ['enroute', 'atport', 'checkedout', 'scheduled', 'departed', 'staying'];
const HOME_GROUP = { enroute: 'On the way to the airport or station', atport: 'At the airport or station', checkedout: 'Checked out, waiting for a car', scheduled: 'Still at the hotel', departed: 'Departed', staying: 'Staying on' };

export function departuresBoard(data, t) {
  const s = stateAt(data, t);
  const rows = s.people.map((p) => {
    const tr = s.homeOf.get(p.id);
    const hotel = s.venue.get(p.hotelVenueId) ?? null;
    if (!tr) return { personId: p.id, person: p, travel: null, status: 'staying', label: 'Staying on', hotel, depart: Infinity };
    const depart = departOf(tr);
    let status = 'departed';
    if (t < tr.checkedOut) status = 'scheduled';
    else if (t < tr.carDepart) status = 'checkedout';
    else if (t < tr.carArrive) status = 'enroute';
    else if (t < depart) status = 'atport';
    const label = { scheduled: 'At the hotel', checkedout: 'Checked out', enroute: 'On the way', atport: tr.mode === 'train' ? 'At the station' : 'At the airport', departed: 'Departed' }[status];
    const delayMin = tr.estDepart === null ? 0 : Math.round((tr.estDepart - tr.schedDepart) / MIN);
    const wasNumber = editsOf(s, 'travel', tr.id).fields.number?.original ?? null;
    return {
      personId: p.id, person: p, travel: tr, status, label, hotel,
      from: s.venue.get(tr.fromVenueId), to: s.venue.get(tr.toVenueId), car: s.car.get(tr.carId) ?? null,
      depart, schedDepart: tr.schedDepart, delayMin, delayed: delayMin >= s.config.delayThresholdMin, wasNumber,
      checkedOut: tr.checkedOut, carDepart: tr.carDepart, carArrive: tr.carArrive,
      margin: depart - tr.carArrive, need: tightNeed(s, tr), tight: depart - tr.carArrive < tightNeed(s, tr),
    };
  });
  rows.sort((a, b) => HOME_ORDER.indexOf(a.status) - HOME_ORDER.indexOf(b.status) || a.depart - b.depart);
  const groups = HOME_ORDER.map((status) => ({ status, label: HOME_GROUP[status], rows: rows.filter((r) => r.status === status) })).filter((g) => g.rows.length);
  return { rows, groups, any: s.homeward.length > 0 };
}

// ---------- host: exceptions ----------
// Each exception is "open" while the host can still act on it and "past" once
// the moment has gone (the car has left, the meal is over).
export function exceptionsAt(data, t) {
  const s = stateAt(data, t);
  const tz = s.config.eventTz;
  const name = (id) => s.person.get(id)?.fullName ?? id;
  const short = (id) => s.person.get(id)?.preferredName ?? id;
  const when = (ms) => `${fmtDay(ms, tz)}, ${fmtTime(ms, tz)}`;
  const out = [];
  const add = (x) => out.push({ people: [], eventId: null, carId: null, ...x });
  const events = liveEvents(s);

  for (const tr of s.homeward) {
    const from = s.venue.get(tr.fromVenueId);
    const depart = departOf(tr);
    if (tr.estDepart !== null && (tr.estDepart - tr.schedDepart) / MIN >= s.config.delayThresholdMin) {
      const wasNumber = editsOf(s, 'travel', tr.id).fields.number?.original ?? null;
      add({
        type: 'delayed', label: 'Delayed departure', severity: 2, phase: t >= depart ? 'past' : 'open', at: depart, people: [tr.personId],
        title: wasNumber ? `${name(tr.personId)} is rebooked and leaves ${durationWords(tr.estDepart - tr.schedDepart)} later` : `${name(tr.personId)}'s trip home is delayed ${durationWords(tr.estDepart - tr.schedDepart)}`,
        detail: `Now leaving ${from.code ?? from.name} at ${fmtTime(depart, tz)}, was ${fmtTime(tr.schedDepart, tz)}.${wasNumber ? ` ${tr.carrier} ${tr.number} replaces ${wasNumber}.` : ''}`,
      });
    }
    const margin = depart - tr.carArrive;
    const need = tightNeed(s, tr);
    if (margin < need) {
      const kind = tr.mode === 'train' ? 'trains' : need === s.config.tightRunDomesticMin * MIN ? 'domestic flights' : 'international flights';
      add({
        type: 'tightRun', label: 'Tight airport run', severity: margin < need / 2 ? 1 : 2, phase: t >= tr.carDepart ? 'past' : 'open', at: tr.carDepart, people: [tr.personId], carId: tr.carId,
        title: `${name(tr.personId)} reaches ${from.code ?? from.name} ${durationWords(margin)} before departure`,
        detail: `${s.car.get(tr.carId)?.label ?? 'The car'} is due at ${fmtTime(tr.carArrive, tz)} and ${tr.carrier} ${tr.number} leaves at ${fmtTime(depart, tz)}. The margin set for ${kind} is ${durationWords(need)}.`,
      });
    }
  }

  for (const tr of s.arrivals) {
    if (tr.estArrive === null) continue;
    const delay = tr.estArrive - tr.schedArrive;
    if (delay / MIN < s.config.delayThresholdMin) continue;
    const first = events
      .filter((e) => s.attendance.some((a) => a.eventId === e.id && a.personId === tr.personId && a.response === 'accepted'))
      .sort((a, b) => a.start - b.start)[0];
    const escalated = Boolean(first) && tr.estArrive > first.start;
    const to = s.venue.get(tr.toVenueId);
    add({
      type: 'delayed', label: 'Delayed arrival', severity: escalated ? 1 : 2, escalated,
      phase: t >= tr.checkedIn ? 'past' : 'open', at: tr.estArrive, people: [tr.personId], eventId: escalated ? first.id : null,
      title: `${name(tr.personId)} is delayed ${durationWords(delay)}`,
      detail: `Now arriving at ${to.code ?? to.name} at ${fmtTime(tr.estArrive, tz)}, was ${fmtTime(tr.schedArrive, tz)}.${escalated ? ` Will miss ${first.title} at ${fmtTime(first.start, tz)}.` : ''}`,
    });
  }

  for (const p of s.people) {
    if (p.rsvpStatus === 'confirmed') continue;
    add({ type: 'unconfirmed', label: 'Unconfirmed attendee', severity: 2, phase: 'open', at: t, people: [p.id], title: `${p.fullName} has not confirmed attendance`, detail: 'RSVP is still open for the offsite as a whole.' });
  }
  for (const a of s.attendance) {
    if (a.response !== 'needsAction') continue;
    const e = events.find((x) => x.id === a.eventId);
    if (!e || e.start <= t || e.start - t > s.config.unconfirmedWindowHours * HOUR) continue;
    add({
      type: 'unconfirmed', label: 'Unconfirmed attendee', severity: e.start - t <= 3 * HOUR ? 1 : 2, phase: 'open', at: e.start, people: [a.personId], eventId: e.id,
      title: `${name(a.personId)} has not answered for ${e.title}`,
      detail: `Starts ${when(e.start)}, in ${durationWords(e.start - t)}.`,
    });
  }

  const runs = new Map();
  for (const tr of s.travel) {
    if (!tr.carId) continue;
    // An arrival run starts where the traveler landed; a run home starts at the hotel.
    const startsAt = tr.direction === 'depart' ? s.person.get(tr.personId)?.hotelVenueId : tr.toVenueId;
    const key = `${tr.carId}|${tr.carDepart}|${startsAt}`;
    const run = runs.get(key) ?? { carId: tr.carId, carDepart: tr.carDepart, from: startsAt, riders: [] };
    run.riders.push(tr.personId);
    runs.set(key, run);
  }
  for (const run of runs.values()) {
    const car = s.car.get(run.carId);
    const from = s.venue.get(run.from);
    const who = `${fmtTime(run.carDepart, tz)} from ${from.code ?? from.name}: ${run.riders.map(short).join(', ')}.`;
    const phase = t >= run.carDepart ? 'past' : 'open';
    if (run.riders.length > car.capacity) {
      add({ type: 'overCapacity', label: 'Car over capacity', severity: 1, phase, at: run.carDepart, people: run.riders, carId: car.id, title: `${car.label} is over capacity: ${run.riders.length} riders, ${car.capacity} seats`, detail: who });
    }
    const empty = car.capacity - run.riders.length;
    if (empty >= s.config.carEmptySeatsFlag) {
      add({ type: 'emptySeats', label: 'Car with empty seats', severity: 3, phase, at: run.carDepart, people: run.riders, carId: car.id, title: `${car.label} has ${empty} empty seats`, detail: who });
    }
  }

  for (const a of s.attendance) {
    if (a.response !== 'accepted') continue;
    const p = s.person.get(a.personId);
    const e = events.find((x) => x.id === a.eventId);
    if (!p?.dietary.length || !e?.isMeal) continue;
    const missing = p.dietary.filter((d) => !e.dietarySupported.includes(d)); // every one of a person's preferences must be covered
    if (!missing.length) continue;
    add({
      type: 'dietary', label: 'Dietary conflict', severity: 2, phase: t >= e.end ? 'past' : 'open', at: e.start, people: [p.id], eventId: e.id,
      title: `No ${missing.join(' or ')} option at ${e.title}`,
      detail: `${p.fullName} (${p.dietary.join(', ')}) has accepted. ${when(e.start)}.`,
    });
  }

  for (const p of s.people) {
    const tr = s.travelOf.get(p.id);
    if (!tr) continue;
    const arrive = arriveOf(tr);
    const first = events
      .filter((e) => e.type === 'session' && e.start >= arrive)
      .filter((e) => s.attendance.some((a) => a.eventId === e.id && a.personId === p.id && a.response !== 'declined'))
      .sort((a, b) => a.start - b.start)[0];
    if (!first) continue;
    const shift = hoursAhead(p.homeTz, first.timeZone, first.start);
    if (Math.abs(shift) < s.config.tzShiftThresholdHours) continue;
    if (!(hhmm(first.start, first.timeZone) < s.config.earlySessionBefore) || first.start - arrive > 24 * HOUR) continue;
    add({
      type: 'tzShift', label: 'Long time zone shift', severity: 3, phase: t >= first.start ? 'past' : 'open', at: first.start, people: [p.id], eventId: first.id,
      title: `${p.fullName} has an early start after a ${Math.abs(shift)} hour shift`,
      detail: `${first.title} starts ${when(first.start)}, ${durationWords(first.start - arrive)} after landing. That is ${fmtTime(first.start, p.homeTz)} at home.`,
    });
  }

  out.sort((a, b) => (a.phase === b.phase ? 0 : a.phase === 'open' ? -1 : 1) || a.severity - b.severity || a.at - b.at);
  return out;
}

// ---------- host: change log ----------
const FIELD_LABEL = {
  start: 'start', end: 'end', venueId: 'venue', status: 'status', estDepart: 'estimated departure', estArrive: 'estimated arrival',
  carDepart: 'car pickup', checkedIn: 'hotel check-in', carId: 'car', checkedOut: 'checkout', carArrive: 'car arrival', number: 'number', vehicle: 'vehicle', capacity: 'seats',
  rsvpStatus: 'RSVP', response: 'response',
};

function showValue(s, c, value) {
  if (value === null || value === undefined) return 'none';
  if (typeof value === 'number' && value > 1e11) return `${fmtTime(value, s.config.eventTz)} ${fmtDay(value, s.config.eventTz).split(' ')[0]}`;
  if (c.prop === 'venueId') return s.venue.get(value)?.name ?? value;
  if (c.prop === 'carId') return s.car.get(value)?.label ?? value;
  if (value === 'needsAction') return 'no answer';
  return String(value);
}

function subjectOf(s, c) {
  if (c.entity === 'event') return s.event.get(c.entityId)?.title ?? c.entityId;
  if (c.entity === 'car') return s.car.get(c.entityId)?.label ?? c.entityId;
  if (c.entity === 'person') return s.person.get(c.entityId)?.fullName ?? c.entityId;
  if (c.entity === 'travel') {
    const tr = s.travelById.get(c.entityId);
    return `${s.person.get(tr?.personId)?.preferredName ?? c.entityId}'s ${tr?.mode === 'train' ? 'train' : 'flight'}${tr?.direction === 'depart' ? ' home' : ''}`;
  }
  const [eventId, personId] = c.entityId.split('|');
  return `${s.person.get(personId)?.preferredName ?? personId}, ${s.event.get(eventId)?.title ?? eventId}`;
}

// Every change made at or before t, newest first.
export function changeLog(data, t) {
  const s = stateAt(data, t);
  return s.applied.map((c) => ({
    id: c.id, at: c.at, author: c.author, audience: c.audience, message: c.message,
    subject: subjectOf(s, c), field: FIELD_LABEL[c.prop] ?? c.field,
    from: showValue(s, c, c.was), to: showValue(s, c, c.value),
  })).reverse();
}

// The newest change at or before t that attendees should see, or null.
export function attendeeNotice(data, t, dismissed = new Set()) {
  const s = stateAt(data, t);
  for (let i = s.applied.length - 1; i >= 0; i--) {
    const c = s.applied[i];
    if (c.audience !== 'host' && c.message && !dismissed.has(c.id)) return c;
  }
  return null;
}

// ---------- attendee: itineraries ----------
// Event cards for the day tabs: every event, with who is coming and what changed.
export function agenda(data, t) {
  const s = stateAt(data, t);
  return s.events.slice().sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)).map((e) => ({
    event: e, venue: s.venue.get(e.venueId), day: dayKey(e.start, e.timeZone),
    phase: t >= e.end ? 'past' : t >= e.start ? 'now' : 'next',
    attendees: s.attendance.filter((a) => a.eventId === e.id && a.response !== 'declined').map((a) => ({ ...a, person: s.person.get(a.personId) })),
    edits: describeEdits(s, 'event', e.id),
  }));
}

// Where the playhead should land when an event is tapped: its start as the
// plan stands at that moment. An event that is moved later in the day must
// not be opened at its old time.
export function eventStartFor(data, eventId, t) {
  let start = stateAt(data, t).event.get(eventId)?.start ?? t;
  for (let i = 0; i < 4; i++) {
    const next = stateAt(data, start).event.get(eventId)?.start ?? start;
    if (next === start) break;
    start = next;
  }
  return start;
}

// What changed on a record, in words, for the "Updated" chip.
function describeEdits(s, entity, id) {
  const fields = editsOf(s, entity, id).fields;
  return Object.entries(fields).map(([prop, f]) => ({ prop, label: FIELD_LABEL[prop] ?? prop, was: showValue(s, f.change, f.original) }));
}

// ---------- attendee: the plan ----------
// Everything that happens, in order, as one list: each takeoff, each landing,
// each car run and each event. It reflects the plan as it stands at t.
const listNames = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

export function planAt(data, t) {
  const s = stateAt(data, t);
  const tz = s.config.eventTz;
  const short = (id) => s.person.get(id)?.preferredName ?? id;
  const items = [];
  const runs = new Map();
  for (const tr of s.homeward) {
    const from = s.venue.get(tr.fromVenueId);
    const to = s.venue.get(tr.toVenueId);
    const train = tr.mode === 'train';
    const city = to.city?.split(',')[0] ?? to.name;
    const depart = departOf(tr);
    const wasNumber = editsOf(s, 'travel', tr.id).fields.number?.original ?? null;
    items.push({
      kind: 'depart', id: `${tr.id}:depart`, icon: tr.mode, start: depart, end: null, people: [tr.personId],
      title: train ? `${short(tr.personId)} leaves for ${city} by train` : `${short(tr.personId)} takes off for ${city}`,
      sub: `${tr.carrier} ${tr.number} from ${from.code && !train ? from.code : from.name}.${wasNumber ? ` Rebooked from ${wasNumber}.` : ''} Arrives ${fmtTime(arriveOf(tr), to.timeZone)} local time.`,
      was: tr.estDepart !== null && tr.estDepart !== tr.schedDepart ? fmtTime(tr.schedDepart, tz) : null,
    });
    if (tr.carId) {
      const hotelId = s.person.get(tr.personId)?.hotelVenueId ?? null;
      const key = `home|${tr.carId}|${tr.carDepart}|${hotelId}|${tr.fromVenueId}`;
      const run = runs.get(key) ?? { carId: tr.carId, start: tr.carDepart, end: tr.carArrive, fromName: s.venue.get(hotelId)?.name ?? 'the hotel', toName: from.code && !train ? from.code : from.name, venueId: hotelId, people: [], moved: false };
      run.people.push(tr.personId);
      run.end = Math.max(run.end, tr.carArrive);
      const edited = editsOf(s, 'travel', tr.id).fields;
      if (edited.carDepart || edited.carId) run.moved = true;
      runs.set(key, run);
    }
  }
  for (const tr of s.arrivals) {
    const from = s.venue.get(tr.fromVenueId);
    const to = s.venue.get(tr.toVenueId);
    const train = tr.mode === 'train';
    const city = from.city?.split(',')[0] ?? from.name;
    const where = to.code && !train ? to.code : to.name;
    const depart = departOf(tr);
    const arrive = arriveOf(tr);
    items.push({
      kind: 'depart', id: `${tr.id}:depart`, icon: tr.mode, start: depart, end: null, people: [tr.personId],
      title: train ? `${short(tr.personId)} leaves ${city} by train` : `${short(tr.personId)} takes off from ${city}`,
      sub: `${tr.carrier} ${tr.number} to ${where}. ${fmtTime(depart, from.timeZone)} local time.`,
      was: tr.estDepart !== null && tr.estDepart !== tr.schedDepart ? fmtTime(tr.schedDepart, tz) : null,
    });
    const late = tr.estArrive !== null && tr.estArrive > tr.schedArrive;
    items.push({
      kind: 'arrive', id: `${tr.id}:arrive`, icon: tr.mode, start: arrive, end: null, people: [tr.personId],
      title: train ? `${short(tr.personId)} arrives at ${to.name}` : `${short(tr.personId)} lands at ${where}`,
      sub: `${train ? `${tr.carrier} ${tr.number}` : to.name}.${late ? ` ${durationWords(tr.estArrive - tr.schedArrive)} late.` : ''}`,
      was: tr.estArrive !== null && tr.estArrive !== tr.schedArrive ? fmtTime(tr.schedArrive, tz) : null,
    });
    if (tr.carId) {
      const hotelId = s.person.get(tr.personId)?.hotelVenueId ?? null;
      const key = `${tr.carId}|${tr.carDepart}|${tr.toVenueId}|${hotelId}`;
      const run = runs.get(key) ?? { carId: tr.carId, start: tr.carDepart, end: tr.checkedIn, fromName: !train && to.code ? to.code : to.name, toName: s.venue.get(hotelId)?.name ?? 'the hotel', venueId: hotelId, people: [], moved: false };
      run.people.push(tr.personId);
      run.end = Math.max(run.end, tr.checkedIn);
      const edited = editsOf(s, 'travel', tr.id).fields;
      if (edited.carDepart || edited.carId) run.moved = true;
      runs.set(key, run);
    }
  }
  for (const [key, run] of runs) {
    const car = s.car.get(run.carId);
    items.push({
      kind: 'car', id: `car:${key}`, icon: 'car', start: run.start, end: run.end, people: run.people, venueId: run.venueId,
      title: `${car?.label ?? 'Car'} leaves ${run.fromName} for ${run.toName}`,
      sub: `${listNames(run.people.map(short))}. Driver ${(car?.driverName ?? 'to be confirmed').replace(/.$/, '')}.`,
      was: null, updated: run.moved,
    });
  }
  for (const e of s.events) {
    const venue = s.venue.get(e.venueId);
    items.push({
      kind: 'event', id: e.id, icon: e.type === 'session' ? 'session' : e.type === 'reception' ? 'reception' : 'meal', start: e.start, end: e.end,
      people: s.attendance.filter((a) => a.eventId === e.id && a.response !== 'declined').map((a) => a.personId),
      maybe: s.attendance.filter((a) => a.eventId === e.id && a.response !== 'declined' && a.response !== 'accepted').map((a) => a.personId),
      title: e.title, sub: [venue?.name, venue?.neighborhood].filter(Boolean).join(', '), venueId: e.venueId, eventId: e.id, type: e.type,
      status: e.status, edits: describeEdits(s, 'event', e.id), was: null,
    });
  }
  const order = { arrive: 0, car: 1, depart: 2, event: 3 };
  items.sort((a, b) => a.start - b.start || order[a.kind] - order[b.kind] || a.id.localeCompare(b.id));
  for (const it of items) {
    it.day = dayKey(it.start, tz);
    it.phase = it.end === null ? (t >= it.start ? 'past' : 'next') : t >= it.end ? 'past' : t >= it.start ? 'now' : 'next';
  }
  const upNext = items.find((it) => it.phase === 'next');
  if (upNext) upNext.upNext = true;
  return items;
}

// One person's own plan: arrival travel plus the events they are invited to.
export function itineraryFor(data, personId, t) {
  const s = stateAt(data, t);
  const person = s.person.get(personId);
  if (!person) return null;
  const tr = s.travelOf.get(personId) ?? null;
  const items = [];
  if (tr) {
    items.push({
      kind: 'travel', id: tr.id, start: departOf(tr), end: arriveOf(tr), travel: tr,
      from: s.venue.get(tr.fromVenueId), to: s.venue.get(tr.toVenueId), car: s.car.get(tr.carId) ?? null,
      hotel: s.venue.get(person.hotelVenueId) ?? null, delayed: tr.estArrive !== null && tr.estArrive !== tr.schedArrive,
      phase: t >= arriveOf(tr) ? 'past' : t >= departOf(tr) ? 'now' : 'next', edits: describeEdits(s, 'travel', tr.id),
    });
  }
  for (const a of s.attendance) {
    if (a.personId !== personId || a.response === 'declined') continue;
    const e = s.event.get(a.eventId);
    if (!e || e.status === 'cancelled') continue;
    items.push({
      kind: 'event', id: e.id, start: e.start, end: e.end, event: e, venue: s.venue.get(e.venueId), response: a.response, role: a.role,
      phase: t >= e.end ? 'past' : t >= e.start ? 'now' : 'next', edits: describeEdits(s, 'event', e.id),
    });
  }
  const home = s.homeOf.get(personId) ?? null;
  if (home) {
    items.push({
      kind: 'travel', home: true, id: home.id, start: departOf(home), end: arriveOf(home), travel: home,
      from: s.venue.get(home.fromVenueId), to: s.venue.get(home.toVenueId), car: s.car.get(home.carId) ?? null,
      hotel: s.venue.get(person.hotelVenueId) ?? null, delayed: home.estDepart !== null && home.estDepart !== home.schedDepart,
      phase: t >= arriveOf(home) ? 'past' : t >= departOf(home) ? 'now' : 'next', edits: describeEdits(s, 'travel', home.id),
    });
  }
  items.sort((a, b) => a.start - b.start);
  const now = t;
  return { person, hotel: s.venue.get(person.hotelVenueId) ?? null, items, staysOn: s.homeward.length > 0 && !home, aheadHours: hoursAhead(person.homeTz, s.config.eventTz, now), aheadWords: aheadWords(hoursAhead(person.homeTz, s.config.eventTz, now)) };
}

// ---------- attendee: add to calendar ----------
// One .ics per person, reflecting the plan as of the playhead. UIDs are stable
// and SEQUENCE rises by one per applied change, so importing again updates
// the existing entries instead of duplicating them.
export function toICS(data, personId, t) {
  const s = stateAt(data, t);
  const plan = itineraryFor(data, personId, t);
  if (!plan) return null;
  const entries = [];
  for (const item of plan.items) {
    if (item.kind === 'travel') {
      const tr = item.travel;
      const verb = tr.mode === 'train' ? 'Train' : 'Flight';
      const carLine = !item.car ? '' : item.home
        ? `${item.car.label} leaves ${item.hotel?.name ?? 'the hotel'} at ${fmtTime(tr.carDepart, s.config.eventTz)}.`
        : `${item.car.label} leaves at ${fmtTime(tr.carDepart, s.config.eventTz)} for ${item.hotel?.name ?? 'the hotel'}.`;
      entries.push({
        uid: `${tr.id}@${s.config.demoDomain}`, start: item.start, end: item.end, sequence: editsOf(s, 'travel', tr.id).count,
        summary: `${verb}${item.home ? ' home' : ''}: ${item.from.code ?? item.from.name} to ${item.to.code ?? item.to.name} (${tr.carrier} ${tr.number})`,
        location: item.from.name,
        description: `Arrives ${item.to.name}. ${carLine}`.trim(),
        status: 'CONFIRMED',
      });
    } else if (item.response === 'accepted' || item.response === 'tentative') {
      const e = item.event;
      entries.push({
        uid: `${e.id}@${s.config.demoDomain}`, start: e.start, end: e.end, sequence: editsOf(s, 'event', e.id).count,
        summary: e.title, location: [item.venue.name, item.venue.neighborhood].filter(Boolean).join(', '), description: e.description,
        status: e.status === 'tentative' || item.response === 'tentative' ? 'TENTATIVE' : 'CONFIRMED',
      });
    }
  }
  return {
    filename: icsFilename(plan.person.fullName),
    text: serializeICS({ calendarName: `${s.config.eventName}: ${plan.person.fullName}`, stamp: t, entries }),
    entries,
  };
}
