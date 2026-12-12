// Validates the eight CSV tabs in data/sheet against SPEC.md.
// Run from the project folder:  node tools/validate.mjs
// Exit code 0 means no errors. Warnings do not fail the run.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { ROOT, HEADERS, readAllTabs, isValidZone, offsetAt, zonedToEpoch } from './lib.mjs';

const errors = [];
const warnings = [];
const notes = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);

const { tabs, problems } = readAllTabs();
problems.forEach(err);
const { People, Events, Attendance, Venues, Travel, Cars, Changes, Config } = tabs;

// ---------- Config ----------
const cfg = Object.fromEntries(Config.map((r) => [r.key, r.value]));
const CONFIG_KEYS = ['firm_name', 'event_name', 'event_tz', 'start_date', 'end_date', 'staged_moment',
  'play_seconds', 'delay_threshold_min', 'unconfirmed_window_hours', 'car_empty_seats_flag',
  'tz_shift_threshold_hours', 'early_session_before',
  'tight_run_international_min', 'tight_run_domestic_min', 'tight_run_train_min'];
for (const k of CONFIG_KEYS) if (!cfg[k]) err(`Config: missing key "${k}"`);
const eventTz = cfg.event_tz;
if (!isValidZone(eventTz)) err(`Config: event_tz "${eventTz}" is not a valid IANA zone`);
for (const k of ['play_seconds', 'delay_threshold_min', 'unconfirmed_window_hours',
  'car_empty_seats_flag', 'tz_shift_threshold_hours']) {
  if (!(Number(cfg[k]) > 0)) err(`Config: ${k} must be a positive number`);
}
if (!/^\d{2}:\d{2}$/.test(cfg.early_session_before ?? '')) err('Config: early_session_before must be HH:MM');
const dayStart = zonedToEpoch(`${cfg.start_date}T00:00`, eventTz);
const dayEnd = zonedToEpoch(`${cfg.end_date}T23:59`, eventTz);
if (Number.isNaN(dayStart) || Number.isNaN(dayEnd)) err('Config: start_date or end_date is not a date');
else {
  const days = Math.round((dayEnd - dayStart) / 86400000);
  if (days !== 3) err(`Config: start_date to end_date spans ${days} days, expected 3`);
  for (const k of ['start_date', 'end_date']) {
    const dow = new Date(`${cfg[k]}T12:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) err(`Config: ${k} ${cfg[k]} falls on a weekend`);
  }
}

// ---------- helpers ----------
function uniqueIds(rows, col, tab) {
  const seen = new Set();
  for (const r of rows) {
    if (!r[col]) err(`${tab}: blank ${col}`);
    else if (seen.has(r[col])) err(`${tab}: duplicate ${col} "${r[col]}"`);
    else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(r[col])) err(`${tab}: id "${r[col]}" is not a short lowercase id`);
    seen.add(r[col]);
  }
  return new Map(rows.map((r) => [r[col], r]));
}
function oneOf(value, allowed, where) {
  if (!allowed.includes(value)) err(`${where}: "${value}" is not one of ${allowed.join(', ')}`);
}
function time(value, tz, where) {
  const t = zonedToEpoch(value, tz);
  if (Number.isNaN(t)) err(`${where}: "${value}" is not a local date-time like 2027-04-20T19:30`);
  return t;
}

const DIETARY = ['vegetarian', 'vegan', 'pescatarian', 'no shellfish'];

// ---------- Venues ----------
const venueById = uniqueIds(Venues, 'venue_id', 'Venues');
for (const v of Venues) {
  const where = `Venues ${v.venue_id}`;
  oneOf(v.type, ['origin', 'arrival', 'hotel', 'office', 'restaurant', 'reception'], where);
  if (!v.name) err(`${where}: blank name`);
  const lat = Number(v.lat);
  const lng = Number(v.lng);
  if (v.lat === '' || v.lng === '') err(`${where}: coordinates missing`);
  else if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) err(`${where}: coordinates out of range`);
  if (!isValidZone(v.time_zone)) err(`${where}: time_zone "${v.time_zone}" is not a valid IANA zone`);
  if (['origin', 'arrival'].includes(v.type) && !v.code) err(`${where}: airport or station needs a code`);
  if (!['origin', 'arrival'].includes(v.type) && !v.neighborhood) err(`${where}: DC venue needs a neighborhood`);
}
// Fictional DC venues should be reasonably close to the centre of Washington.
for (const v of Venues.filter((x) => !['origin', 'arrival'].includes(x.type))) {
  if (Math.abs(Number(v.lat) - 38.9) > 0.1 || Math.abs(Number(v.lng) + 77.03) > 0.12) {
    err(`Venues ${v.venue_id}: coordinates are not in Washington, DC`);
  }
}

// ---------- People ----------
const personById = uniqueIds(People, 'person_id', 'People');
const emails = new Set();
for (const p of People) {
  const where = `People ${p.person_id}`;
  for (const col of ['full_name', 'preferred_name', 'title', 'firm_role', 'home_city', 'ask_me_about', 'avatar']) {
    if (!p[col]) err(`${where}: blank ${col}`);
  }
  if (!/^[a-z.]+@[a-z.]+\.example$/.test(p.email)) err(`${where}: email must be on a reserved .example domain`);
  if (emails.has(p.email)) err(`${where}: duplicate email`);
  emails.add(p.email);
  if (!isValidZone(p.home_tz)) err(`${where}: home_tz "${p.home_tz}" is not a valid IANA zone`);
  oneOf(p.rsvp_status, ['confirmed', 'unconfirmed'], where);
  for (const d of p.dietary ? p.dietary.split(',').map((s) => s.trim()) : []) oneOf(d, DIETARY, `${where} dietary`);
  const hotel = venueById.get(p.hotel_venue_id);
  if (!hotel) err(`${where}: hotel_venue_id "${p.hotel_venue_id}" not in Venues`);
  else if (hotel.type !== 'hotel') err(`${where}: hotel_venue_id points at a ${hotel.type}`);
  const avatarDir = join(ROOT, 'site', 'avatars');
  if (!existsSync(avatarDir)) warn(`${where}: avatar not checked, site/avatars does not exist yet`);
  else if (!existsSync(join(avatarDir, p.avatar))) err(`${where}: avatar file ${p.avatar} is missing`);
  else if (statSync(join(avatarDir, p.avatar)).size > 20 * 1024) err(`${where}: avatar is over 20 KB`);
}

// ---------- Events ----------
const eventById = uniqueIds(Events, 'event_id', 'Events');
const eventTimes = new Map();
for (const e of Events) {
  const where = `Events ${e.event_id}`;
  if (!e.title) err(`${where}: blank title`);
  const tz = e.time_zone || eventTz;
  if (!isValidZone(tz)) err(`${where}: time_zone "${tz}" is not valid`);
  const start = time(e.start, tz, `${where} start`);
  const end = time(e.end, tz, `${where} end`);
  eventTimes.set(e.event_id, { start, end });
  if (!(start < end)) err(`${where}: start is not before end`);
  if (start < dayStart || end > dayEnd + 60000) err(`${where}: falls outside start_date to end_date`);
  if (!venueById.has(e.venue_id)) err(`${where}: venue_id "${e.venue_id}" not in Venues`);
  else if (['origin', 'arrival'].includes(venueById.get(e.venue_id).type)) err(`${where}: held at an airport or station`);
  oneOf(e.status, ['confirmed', 'tentative', 'cancelled'], where);
  oneOf(e.type, ['session', 'breakfast', 'dinner', 'reception'], where);
  oneOf(e.is_meal, ['yes', ''], `${where} is_meal`);
  if (['breakfast', 'dinner'].includes(e.type) && e.is_meal !== 'yes') err(`${where}: a ${e.type} must have is_meal yes`);
  for (const d of e.dietary_supported ? e.dietary_supported.split(',').map((s) => s.trim()) : []) {
    oneOf(d, DIETARY, `${where} dietary_supported`);
  }
  if (e.is_meal === 'yes' && !e.dietary_supported) err(`${where}: meal with no dietary_supported list`);
}

// ---------- Attendance ----------
const attKeys = new Set();
for (const a of Attendance) {
  const key = `${a.event_id}|${a.person_id}`;
  if (attKeys.has(key)) err(`Attendance: duplicate row ${key}`);
  attKeys.add(key);
  if (!eventById.has(a.event_id)) err(`Attendance ${key}: event not in Events`);
  if (!personById.has(a.person_id)) err(`Attendance ${key}: person not in People`);
  oneOf(a.response, ['accepted', 'tentative', 'needsAction', 'declined'], `Attendance ${key}`);
  oneOf(a.role, ['host', 'presenter', 'attendee'], `Attendance ${key}`);
}
for (const e of Events) {
  if (!Attendance.some((a) => a.event_id === e.event_id)) err(`Events ${e.event_id}: nobody is invited`);
}

// ---------- Cars ----------
const carById = uniqueIds(Cars, 'car_id', 'Cars');
for (const c of Cars) {
  oneOf(c.vehicle, ['sedan', 'suv', 'van'], `Cars ${c.car_id}`);
  if (!(Number.isInteger(Number(c.capacity)) && Number(c.capacity) > 0)) err(`Cars ${c.car_id}: capacity must be a whole number`);
  if (!c.label || !c.driver_name) err(`Cars ${c.car_id}: blank label or driver_name`);
}

// ---------- Travel ----------
const travelById = uniqueIds(Travel, 'travel_id', 'Travel');
function travelTimes(t, where) {
  const from = venueById.get(t.from_venue_id);
  const to = venueById.get(t.to_venue_id);
  if (!from || !to) return null;
  const out = {
    schedDepart: time(t.sched_depart, from.time_zone, `${where} sched_depart`),
    schedArrive: time(t.sched_arrive, to.time_zone, `${where} sched_arrive`),
    estDepart: t.est_depart ? time(t.est_depart, from.time_zone, `${where} est_depart`) : null,
    estArrive: t.est_arrive ? time(t.est_arrive, to.time_zone, `${where} est_arrive`) : null,
  };
  // The hotel-side columns are always Washington time: the "to" end of an
  // arrival, the "from" end of a trip home.
  const dc = t.direction === 'depart' ? from.time_zone : to.time_zone;
  out.home = t.direction === 'depart';
  out.carDepart = time(t.car_depart, dc, `${where} car_depart`);
  if (out.home) {
    out.checkedOut = time(t.checked_out, dc, `${where} checked_out`);
    out.carArrive = time(t.car_arrive, dc, `${where} car_arrive`);
  } else out.checkedIn = time(t.checked_in, dc, `${where} checked_in`);
  out.depart = out.estDepart ?? out.schedDepart;
  out.arrive = out.estArrive ?? out.schedArrive;
  return out;
}
function checkTravelOrder(t, where) {
  const x = travelTimes(t, where);
  if (!x) return;
  if (!(x.schedDepart < x.schedArrive)) err(`${where}: scheduled departure is not before arrival`);
  if (!(x.depart < x.arrive)) err(`${where}: estimated departure is not before arrival`);
  const hours = (x.schedArrive - x.schedDepart) / 3600000;
  if (hours > 20) err(`${where}: leg is ${hours.toFixed(1)} hours long`);
  if (x.estArrive !== null && x.estArrive < x.schedArrive) warn(`${where}: estimated arrival is earlier than scheduled`);
  if (x.home) {
    if (!(x.checkedOut <= x.carDepart)) err(`${where}: car leaves before checkout`);
    if (!(x.carDepart < x.carArrive)) err(`${where}: car_arrive is not after car_depart`);
    if (!(x.carArrive < x.depart)) err(`${where}: the car reaches the airport or station after departure`);
    if (t.checked_in) err(`${where}: checked_in must be blank on a departure row`);
    return;
  }
  if (t.checked_out || t.car_arrive) err(`${where}: checked_out and car_arrive must be blank on an arrival row`);
  if (!(x.arrive <= x.carDepart)) err(`${where}: car leaves before the traveler arrives`);
  if (!(x.carDepart < x.checkedIn)) err(`${where}: checked_in is not after car_depart`);
}
const travelCount = new Map();
for (const t of Travel) {
  const where = `Travel ${t.travel_id}`;
  if (!personById.has(t.person_id)) err(`${where}: person_id not in People`);
  oneOf(t.direction, ['', 'arrive', 'depart'], where);
  const home = t.direction === 'depart';
  const countKey = `${t.person_id}|${home ? 'depart' : 'arrive'}`;
  travelCount.set(countKey, (travelCount.get(countKey) ?? 0) + 1);
  oneOf(t.mode, ['flight', 'train'], where);
  if (!t.carrier || !t.number) err(`${where}: blank carrier or number`);
  const from = venueById.get(t.from_venue_id);
  const to = venueById.get(t.to_venue_id);
  if (!from) err(`${where}: from_venue_id not in Venues`);
  else if (from.type !== (home ? 'arrival' : 'origin')) err(`${where}: from_venue_id is a ${from.type}, expected ${home ? 'arrival' : 'origin'}`);
  if (!to) err(`${where}: to_venue_id not in Venues`);
  else if (to.type !== (home ? 'origin' : 'arrival')) err(`${where}: to_venue_id is a ${to.type}, expected ${home ? 'origin' : 'arrival'}`);
  if (!carById.has(t.car_id)) err(`${where}: car_id not in Cars`);
  if (t.est_depart || t.est_arrive) err(`${where}: est_depart and est_arrive must be blank in the base data`);
  checkTravelOrder(t, where);
}
for (const p of People) {
  const n = travelCount.get(`${p.person_id}|arrive`) ?? 0;
  if (n !== 1) err(`People ${p.person_id}: has ${n} arrival rows, expected 1`);
  const d = travelCount.get(`${p.person_id}|depart`) ?? 0;
  if (d > 1) err(`People ${p.person_id}: has ${d} departure rows, expected at most 1`);
}

// ---------- Changes: replay them over a copy of the base data ----------
const state = structuredClone({ People, Events, Attendance, Travel, Cars });
const lookup = {
  person: (id) => state.People.find((r) => r.person_id === id),
  event: (id) => state.Events.find((r) => r.event_id === id),
  travel: (id) => state.Travel.find((r) => r.travel_id === id),
  car: (id) => state.Cars.find((r) => r.car_id === id),
  attendance: (id) => state.Attendance.find((r) => `${r.event_id}|${r.person_id}` === id),
};
const entityHeaders = { person: HEADERS.People, event: HEADERS.Events, travel: HEADERS.Travel, car: HEADERS.Cars, attendance: HEADERS.Attendance };
uniqueIds(Changes, 'change_id', 'Changes');
const changeTimes = [];
let lastAt = -Infinity;
function applyChange(c) {
  const row = lookup[c.entity]?.(c.entity_id);
  if (row) row[c.field] = c.new_value;
}
for (const c of Changes) {
  const where = `Changes ${c.change_id}`;
  const at = time(c.at, eventTz, `${where} at`);
  if (at < lastAt) err(`${where}: rows are not in time order`);
  lastAt = at;
  changeTimes.push(at);
  oneOf(c.entity, Object.keys(lookup), where);
  oneOf(c.audience, ['attendees', 'host', 'both'], where);
  if (!c.author || !c.message) err(`${where}: blank author or message`);
  const row = lookup[c.entity]?.(c.entity_id);
  if (!row) { err(`${where}: entity_id "${c.entity_id}" not found`); continue; }
  if (!entityHeaders[c.entity].includes(c.field)) { err(`${where}: "${c.field}" is not a column of ${c.entity}`); continue; }
  if (row[c.field] !== c.old_value) err(`${where}: old_value "${c.old_value}" does not match the current value "${row[c.field]}"`);
  if (c.old_value === c.new_value) err(`${where}: old and new value are the same`);
  applyChange(c);
}
// The final state must still be a consistent plan.
for (const t of state.Travel) {
  if (!carById.has(t.car_id)) err(`Travel ${t.travel_id} after changes: car_id not in Cars`);
  checkTravelOrder(t, `Travel ${t.travel_id} after changes`);
}
// A trip home must start after that person's last accepted event.
for (const t of state.Travel.filter((x) => x.direction === 'depart')) {
  const ends = state.Events.filter((e) => e.status !== 'cancelled' && state.Attendance.some((a) => a.event_id === e.event_id && a.person_id === t.person_id && a.response === 'accepted'))
    .map((e) => zonedToEpoch(e.end, e.time_zone || eventTz));
  const x = travelTimes(t, `Travel ${t.travel_id}`);
  if (x && ends.length && x.carDepart < Math.max(...ends) + 30 * 60000) err(`Travel ${t.travel_id}: the car leaves less than 30 minutes after that person's last accepted event`);
}
for (const e of state.Events) {
  const tz = e.time_zone || eventTz;
  if (!(zonedToEpoch(e.start, tz) < zonedToEpoch(e.end, tz))) err(`Events ${e.event_id} after changes: start is not before end`);
  if (!venueById.has(e.venue_id)) err(`Events ${e.event_id} after changes: venue_id not in Venues`);
}

// ---------- Playback range and staged moment ----------
const firstDeparture = Math.min(...Travel.filter((t) => t.direction !== 'depart').map((t) => travelTimes(t, `Travel ${t.travel_id}`)?.schedDepart ?? Infinity));
const lastEventEnd = Math.max(...state.Events.map((e) => zonedToEpoch(e.end, e.time_zone || eventTz)));
const staged = time(cfg.staged_moment, eventTz, 'Config staged_moment');
const lastLeaving = Math.max(-Infinity, ...state.Travel.filter((t) => t.direction === 'depart').map((t) => travelTimes(t, `Travel ${t.travel_id}`)?.depart ?? -Infinity));
const playbackEnd = Math.max(lastEventEnd, lastLeaving);
if (!(staged > firstDeparture && staged < lastEventEnd)) err('Config: staged_moment is outside the playback range');
for (const at of changeTimes) if (at < firstDeparture || at > playbackEnd) err('Changes: a row falls outside the playback range');

// ---------- Exceptions (SPEC 5.2), evaluated at chosen moments ----------
function stateAt(t) {
  const s = structuredClone({ People, Events, Attendance, Travel, Cars });
  const find = {
    person: (id) => s.People.find((r) => r.person_id === id),
    event: (id) => s.Events.find((r) => r.event_id === id),
    travel: (id) => s.Travel.find((r) => r.travel_id === id),
    car: (id) => s.Cars.find((r) => r.car_id === id),
    attendance: (id) => s.Attendance.find((r) => `${r.event_id}|${r.person_id}` === id),
  };
  Changes.forEach((c, i) => {
    if (changeTimes[i] <= t) { const row = find[c.entity]?.(c.entity_id); if (row) row[c.field] = c.new_value; }
  });
  return s;
}
function exceptionsAt(t) {
  const s = stateAt(t);
  const out = { delayed: [], unconfirmed: [], overCapacity: [], emptySeats: [], dietary: [], tzShift: [], tightRun: [] };
  const evStart = (e) => zonedToEpoch(e.start, e.time_zone || eventTz);
  const live = s.Events.filter((e) => e.status !== 'cancelled');
  for (const tr of s.Travel) {
    const x = travelTimes(tr, 'x');
    if (x.home) {
      if (x.estDepart !== null && (x.estDepart - x.schedDepart) / 60000 >= Number(cfg.delay_threshold_min)) out.delayed.push(`${tr.person_id} (trip home)`);
      const far = venueById.get(tr.to_venue_id);
      const need = tr.mode === 'train' ? cfg.tight_run_train_min : /United States$/.test(far.city) ? cfg.tight_run_domestic_min : cfg.tight_run_international_min;
      const margin = (x.depart - x.carArrive) / 60000;
      if (margin < Number(need)) out.tightRun.push(`${tr.person_id} (${margin} min before departure, needs ${need})`);
      continue;
    }
    if (x.estArrive !== null && (x.estArrive - x.schedArrive) / 60000 >= Number(cfg.delay_threshold_min)) {
      const accepted = live.filter((e) => s.Attendance.some((a) => a.event_id === e.event_id && a.person_id === tr.person_id && a.response === 'accepted'));
      const first = accepted.sort((a, b) => evStart(a) - evStart(b))[0];
      const escalated = first && x.estArrive > evStart(first);
      out.delayed.push(`${tr.person_id}${escalated ? ` (escalated, misses ${first.event_id})` : ''}`);
    }
  }
  for (const p of s.People) if (p.rsvp_status !== 'confirmed') out.unconfirmed.push(`${p.person_id} (rsvp)`);
  for (const a of s.Attendance) {
    const e = live.find((x) => x.event_id === a.event_id);
    if (a.response === 'needsAction' && e) {
      const start = evStart(e);
      if (start > t && start - t <= Number(cfg.unconfirmed_window_hours) * 3600000) out.unconfirmed.push(`${a.person_id} for ${a.event_id}`);
    }
  }
  const runs = new Map();
  for (const tr of s.Travel) {
    const key = `${tr.car_id} at ${tr.car_depart}`;
    runs.set(key, [...(runs.get(key) ?? []), tr.person_id]);
  }
  for (const [key, riders] of runs) {
    const cap = Number(s.Cars.find((c) => c.car_id === key.split(' ')[0]).capacity);
    if (riders.length > cap) out.overCapacity.push(`${key}: ${riders.length} riders, ${cap} seats`);
    if (cap - riders.length >= Number(cfg.car_empty_seats_flag)) out.emptySeats.push(`${key}: ${riders.length} riders, ${cap} seats`);
  }
  for (const a of s.Attendance.filter((x) => x.response === 'accepted')) {
    const p = s.People.find((x) => x.person_id === a.person_id);
    const e = live.find((x) => x.event_id === a.event_id);
    if (p?.dietary && e?.is_meal === 'yes' && p.dietary.split(',').some((d) => !e.dietary_supported.split(',').map((x) => x.trim()).includes(d.trim()))) {
      out.dietary.push(`${p.person_id} (${p.dietary}) at ${e.event_id}`);
    }
  }
  for (const p of s.People) {
    const tr = s.Travel.find((x) => x.person_id === p.person_id && x.direction !== 'depart');
    const arrive = travelTimes(tr, 'x').arrive;
    const sessions = live
      .filter((e) => e.type === 'session' && evStart(e) >= arrive)
      .filter((e) => s.Attendance.some((a) => a.event_id === e.event_id && a.person_id === p.person_id && a.response !== 'declined'))
      .sort((a, b) => evStart(a) - evStart(b));
    const first = sessions[0];
    if (!first) continue;
    const tz = first.time_zone || eventTz;
    const shiftHours = Math.abs(offsetAt(evStart(first), p.home_tz) - offsetAt(evStart(first), tz)) / 3600000;
    const early = first.start.slice(11) < cfg.early_session_before;
    if (shiftHours >= Number(cfg.tz_shift_threshold_hours) && early && evStart(first) - arrive <= 24 * 3600000) {
      out.tzShift.push(`${p.person_id} (${shiftHours} h shift, first session ${first.event_id})`);
    }
  }
  return out;
}
const TYPES = { delayed: 'Delayed arrival', unconfirmed: 'Unconfirmed attendee', overCapacity: 'Car over capacity', emptySeats: 'Car with empty seats', dietary: 'Dietary conflict', tzShift: 'Long time zone shift', tightRun: 'Tight airport run' };
const everSeen = Object.fromEntries(Object.keys(TYPES).map((k) => [k, false]));
for (const t of [firstDeparture, ...changeTimes, staged, lastEventEnd, playbackEnd]) {
  const ex = exceptionsAt(t);
  for (const k of Object.keys(TYPES)) if (ex[k].length) everSeen[k] = true;
}
const hasTripsHome = Travel.some((t) => t.direction === 'depart');
for (const [k, label] of Object.entries(TYPES)) if (!everSeen[k] && (k !== 'tightRun' || hasTripsHome)) err(`Seeding: no "${label}" exception at any checked moment`);
if (hasTripsHome && !Changes.some((c) => c.entity === 'travel' && c.field === 'number' && Travel.find((t) => t.travel_id === c.entity_id)?.direction === 'depart')) err('Seeding: no rebooked trip home in Changes');
const atStaged = exceptionsAt(staged);
notes.push(`Exceptions at the staged moment (${cfg.staged_moment}):`);
for (const [k, label] of Object.entries(TYPES)) notes.push(`  ${label}: ${atStaged[k].length ? atStaged[k].join('; ') : 'none'}`);
if (Changes.length < 4) err(`Seeding: ${Changes.length} changes, need at least 4`);
if (!Changes.some((c) => c.entity === 'event' && c.field === 'start' && eventById.get(c.entity_id)?.type === 'dinner')) err('Seeding: no moved dinner in Changes');
if (!Changes.some((c) => c.entity === 'travel' && c.field === 'est_arrive')) err('Seeding: no flight delay in Changes');

// ---------- Constraint word check (SPEC section 9) ----------
// A first filter only. Every line still gets read by a person before sign-off.
const WORDS = {
  age: /\b(age|aged|ages|years? old|born|birthday|retire\w*|young\w*|old|older|oldest|elder\w*|senior|grand(pa|ma|father|mother|child|children|kids?|son|daughter)\w*|since (19|20)\d\d)\b/i,
  family: /\b(married|marriage|wife|husband|spouse|fianc\w+|girlfriend|boyfriend|kids?|child|children|son|sons|daughter\w*|baby|babies|newborn|pregnan\w*|mom|mum|dad|mother|father|parent\w*|twins?|sibling\w*|brother\w*|sister\w*|famil\w+|divorce\w*|wedding|honeymoon|nephew|niece|uncle|aunt)\b/i,
  health: /\b(health\w*|ill|illness|sick\w*|disease|diagnos\w*|surgery|cancer|diabet\w*|allerg\w*|therap\w*|medic\w*|recover\w*|injur\w*|disab\w*|sober|sobriety|rehab\w*|diet|dieting|weight|gluten|celiac|coeliac|lactose|intoleran\w*|mental|anxiety|depress\w*|doctor|hospital|chronic|condition)\b/i,
  religion: /\b(religio\w*|church\w*|mosque|temple|synagogue|pray\w*|faith|god|bible|quran|torah|christian\w*|muslim\w*|islam\w*|hindu\w*|buddh\w*|jewish|judais\w*|catholic\w*|sikh\w*|halal|kosher|lent|ramadan|christmas|easter|diwali|eid|hanukkah|passover|sabbath|shabbat|pilgrim\w*|missionar\w*|worship\w*|spiritual\w*)\b/i,
  politics: /\b(politic\w*|election\w*|campaign\w*|vote\w*|voting|democrat\w*|republican\w*|conservative\w*|liberal\w*|labour|tory|tories|senator\w*|congress\w*|parliament\w*|activis\w*|protest\w*|lobby\w*|president\w*|government\w*|left-wing|right-wing|union|party)\b/i,
};
const checked = [
  ...People.flatMap((p) => [[`People ${p.person_id} ask_me_about`, p.ask_me_about], [`People ${p.person_id} firm_role`, p.firm_role]]),
  ...Events.flatMap((e) => [[`Events ${e.event_id} title`, e.title], [`Events ${e.event_id} description`, e.description]]),
  ...Changes.map((c) => [`Changes ${c.change_id} message`, c.message]),
];
let wordHits = 0;
for (const [where, text] of checked) {
  for (const [topic, re] of Object.entries(WORDS)) {
    const m = re.exec(text);
    if (m) { wordHits++; err(`${where}: word check hit "${m[0]}" (${topic})`); }
  }
}
notes.push(`Constraint word check: ${checked.length} lines checked, ${wordHits} hits.`);

// ---------- Dash check across every text file in the repo ----------
const TEXT_EXT = new Set(['.md', '.csv', '.json', '.svg', '.mjs', '.js', '.html', '.css', '.txt', '']);
const EM = String.fromCharCode(0x2014); // built from its code so this file stays clean
const EN = String.fromCharCode(0x2013);
let filesScanned = 0;
let emCount = 0;
let enCount = 0;
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { walk(full); continue; }
    if (!TEXT_EXT.has(extname(name))) continue;
    filesScanned++;
    const lines = readFileSync(full, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const em = line.split(EM).length - 1;
      const en = line.split(EN).length - 1;
      emCount += em;
      enCount += en;
      if (em) err(`${relative(ROOT, full)} line ${i + 1}: em dash`);
      if (en) err(`${relative(ROOT, full)} line ${i + 1}: en dash`);
    });
  }
})(ROOT);
notes.push(`Dash check: ${filesScanned} text files scanned, ${emCount} em dashes, ${enCount} en dashes.`);

// ---------- Report ----------
console.log(`Rows: ${Object.entries(tabs).map(([k, v]) => `${k} ${v.length}`).join(', ')}`);
notes.forEach((n) => console.log(n));
warnings.forEach((w) => console.log(`WARNING  ${w}`));
errors.forEach((e) => console.log(`ERROR    ${e}`));
console.log(`\n${errors.length} errors, ${warnings.length} warnings.`);
process.exit(errors.length ? 1 : 0);
