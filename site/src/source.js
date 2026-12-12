// The one file that knows where the data comes from (SPEC.md section 7).
// Everything else in the site works on the OffsiteData object this returns.
// Reading from another source means replacing this file and nothing else.
import { zonedToEpoch, isValidZone } from './time.js';

// The published Google Sheet. Every row in it is fictional.
export const SHEET = {
  pubBase: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTOJDBpL0LN6NlqZiFKCCM2K-AlNkpVkm2dsoEhczTTWTfEw_fDS5_LXoTVlB-7ljnyzE9Yfv7Zty6g/pub',
  gids: {
    People: '909660257', Events: '127450045', Attendance: '1000836310', Venues: '505283960',
    Travel: '87181531', Cars: '1905004500', Changes: '278490175', Config: '2052067031',
  },
};
export const TABS = Object.keys(SHEET.gids);

// RFC 4180 CSV: quoted fields, doubled quotes, commas and line breaks inside
// quotes, LF or CRLF. Returns an array of string arrays.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

// CSV text -> row objects keyed by header name, so column order never matters.
export function csvToRows(text) {
  const table = parseCsv(text);
  const headers = (table[0] ?? []).map((h) => h.trim());
  return table.slice(1).map((cells) => Object.fromEntries(headers.map((h, i) => [h, (cells[i] ?? '').trim()])));
}

// The bundled snapshot stores each tab as { headers, rows } to keep it small.
// This turns it back into row objects, the same shape csvToRows gives.
export function expandTabs(tabs) {
  return Object.fromEntries(Object.entries(tabs ?? {}).map(([name, tab]) => [name,
    Array.isArray(tab) ? tab : (tab.rows ?? []).map((cells) => Object.fromEntries(tab.headers.map((h, i) => [h, cells[i] ?? ''])))]));
}

const str = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
const num = (v) => (str(v) === null || Number.isNaN(Number(v)) ? null : Number(v));
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

// Which sheet columns hold local date-times, and whose zone they are read in.
// "dc" is the Washington end of the trip: where an arrival lands, where a
// trip home starts.
const TRAVEL_TIME_ZONE = {
  sched_depart: 'from', est_depart: 'from',
  sched_arrive: 'to', est_arrive: 'to',
  car_depart: 'dc', checked_in: 'dc', checked_out: 'dc', car_arrive: 'dc',
};
const travelZone = (col, direction, from, to) => {
  const end = TRAVEL_TIME_ZONE[col] === 'dc' ? (direction === 'depart' ? 'from' : 'to') : TRAVEL_TIME_ZONE[col];
  return (end === 'from' ? from : to).timeZone;
};

// Raw tabs (rows of strings) -> validated, normalized OffsiteData.
// Bad rows never throw: they are dropped or defaulted and listed in warnings.
export function normalize(tabs, source = 'snapshot') {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const rows = (name) => (Array.isArray(tabs?.[name]) ? tabs[name] : (warn(`${name}: tab missing`), []));

  const raw = Object.fromEntries(rows('Config').map((r) => [r.key, r.value]));
  const eventTz = isValidZone(raw.event_tz) ? raw.event_tz : (warn('Config: event_tz missing or invalid, using America/New_York'), 'America/New_York');
  const numberOr = (key, fallback) => (num(raw[key]) ?? (warn(`Config: ${key} missing, using ${fallback}`), fallback));
  const config = {
    firmName: str(raw.firm_name) ?? 'Offsite',
    eventName: str(raw.event_name) ?? 'Offsite',
    eventTz,
    startDate: str(raw.start_date),
    endDate: str(raw.end_date),
    stagedMoment: zonedToEpoch(raw.staged_moment, eventTz),
    playSeconds: numberOr('play_seconds', 40),
    delayThresholdMin: numberOr('delay_threshold_min', 15),
    unconfirmedWindowHours: numberOr('unconfirmed_window_hours', 24),
    carEmptySeatsFlag: numberOr('car_empty_seats_flag', 2),
    tzShiftThresholdHours: numberOr('tz_shift_threshold_hours', 8),
    tightRunInternationalMin: numberOr('tight_run_international_min', 120),
    tightRunDomesticMin: numberOr('tight_run_domestic_min', 75),
    tightRunTrainMin: numberOr('tight_run_train_min', 20),
    earlySessionBefore: /^\d{1,2}:\d{2}$/.test(raw.early_session_before ?? '') ? raw.early_session_before.padStart(5, '0') : '09:00',
    demoDomain: str(raw.demo_domain) ?? 'offsite.example',
  };
  if (Number.isNaN(config.stagedMoment)) { warn('Config: staged_moment missing or invalid'); config.stagedMoment = null; }

  const venues = [];
  for (const r of rows('Venues')) {
    const lat = num(r.lat);
    const lng = num(r.lng);
    if (!str(r.venue_id) || lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) { warn(`Venues: dropped "${r.venue_id}" (id or coordinates missing)`); continue; }
    const timeZone = isValidZone(r.time_zone) ? r.time_zone : (warn(`Venues ${r.venue_id}: bad time zone, using event zone`), eventTz);
    venues.push({ id: r.venue_id, name: str(r.name) ?? r.venue_id, type: str(r.type), code: str(r.code), neighborhood: str(r.neighborhood), city: str(r.city), lat, lng, timeZone });
  }
  const venueById = new Map(venues.map((v) => [v.id, v]));

  const people = [];
  for (const r of rows('People')) {
    if (!str(r.person_id) || !str(r.full_name)) { warn(`People: dropped a row with no id or name`); continue; }
    people.push({
      id: r.person_id, fullName: r.full_name, preferredName: str(r.preferred_name) ?? r.full_name.split(' ')[0],
      email: str(r.email), title: str(r.title), firmRole: str(r.firm_role), homeCity: str(r.home_city),
      homeTz: isValidZone(r.home_tz) ? r.home_tz : (warn(`People ${r.person_id}: bad home_tz, using event zone`), eventTz),
      askMeAbout: str(r.ask_me_about), avatar: str(r.avatar),
      rsvpStatus: r.rsvp_status === 'confirmed' ? 'confirmed' : 'unconfirmed',
      dietary: str(r.dietary) ? r.dietary.split(',').map((s) => s.trim()).filter(Boolean) : [], // a person may have several
      hotelVenueId: venueById.has(r.hotel_venue_id) ? r.hotel_venue_id : (warn(`People ${r.person_id}: hotel not in Venues`), null),
    });
  }
  const personById = new Map(people.map((p) => [p.id, p]));

  const events = [];
  for (const r of rows('Events')) {
    const timeZone = str(r.time_zone) && isValidZone(r.time_zone) ? r.time_zone : eventTz;
    const start = zonedToEpoch(r.start, timeZone);
    const end = zonedToEpoch(r.end, timeZone);
    if (!str(r.event_id) || Number.isNaN(start) || Number.isNaN(end) || !venueById.has(r.venue_id)) { warn(`Events: dropped "${r.event_id}" (bad time or venue)`); continue; }
    events.push({
      id: r.event_id, title: str(r.title) ?? r.event_id, description: str(r.description), start, end, timeZone,
      venueId: r.venue_id,
      status: ['confirmed', 'tentative', 'cancelled'].includes(r.status) ? r.status : 'confirmed',
      type: ['session', 'breakfast', 'dinner', 'reception'].includes(r.type) ? r.type : 'session',
      isMeal: r.is_meal === 'yes',
      dietarySupported: str(r.dietary_supported) ? r.dietary_supported.split(',').map((s) => s.trim()).filter(Boolean) : [],
    });
  }
  const eventById = new Map(events.map((e) => [e.id, e]));

  const attendance = [];
  for (const r of rows('Attendance')) {
    if (!eventById.has(r.event_id) || !personById.has(r.person_id)) { warn(`Attendance: dropped ${r.event_id}|${r.person_id} (unknown event or person)`); continue; }
    attendance.push({
      eventId: r.event_id, personId: r.person_id,
      response: ['accepted', 'tentative', 'needsAction', 'declined'].includes(r.response) ? r.response : 'needsAction',
      role: ['host', 'presenter', 'attendee'].includes(r.role) ? r.role : 'attendee',
    });
  }

  const cars = [];
  for (const r of rows('Cars')) {
    if (!str(r.car_id)) continue;
    cars.push({ id: r.car_id, label: str(r.label) ?? r.car_id, vehicle: str(r.vehicle), capacity: num(r.capacity) ?? 0, driverName: str(r.driver_name) });
  }
  const carById = new Map(cars.map((c) => [c.id, c]));

  const travel = [];
  for (const r of rows('Travel')) {
    const from = venueById.get(r.from_venue_id);
    const to = venueById.get(r.to_venue_id);
    if (!str(r.travel_id) || !personById.has(r.person_id) || !from || !to) { warn(`Travel: dropped "${r.travel_id}" (unknown person or venue)`); continue; }
    const direction = r.direction === 'depart' ? 'depart' : 'arrive'; // blank means arrive
    const at = (col) => (str(r[col]) ? zonedToEpoch(r[col], travelZone(col, direction, from, to)) : null);
    const t = {
      id: r.travel_id, personId: r.person_id, mode: r.mode === 'train' ? 'train' : 'flight',
      carrier: str(r.carrier), number: str(r.number), fromVenueId: from.id, toVenueId: to.id,
      schedDepart: at('sched_depart'), schedArrive: at('sched_arrive'), estDepart: at('est_depart'), estArrive: at('est_arrive'),
      carId: carById.has(r.car_id) ? r.car_id : null, carDepart: at('car_depart'), checkedIn: at('checked_in'),
      direction, checkedOut: at('checked_out'), carArrive: at('car_arrive'),
    };
    const needed = direction === 'depart' ? [t.schedDepart, t.schedArrive, t.carDepart, t.checkedOut, t.carArrive] : [t.schedDepart, t.schedArrive, t.carDepart, t.checkedIn];
    if (needed.some((x) => x === null || Number.isNaN(x))) { warn(`Travel: dropped "${r.travel_id}" (bad time)`); continue; }
    if (Number.isNaN(t.estDepart)) t.estDepart = null;
    if (Number.isNaN(t.estArrive)) t.estArrive = null;
    travel.push(t);
  }
  const travelById = new Map(travel.map((t) => [t.id, t]));

  // Changes carry the sheet's own text (for the log) and a typed value ready
  // to apply to the normalized record.
  const typed = (entity, record, field, value) => {
    if (str(value) === null) return null;
    if (entity === 'event' && (field === 'start' || field === 'end')) return zonedToEpoch(value, record.timeZone);
    if (entity === 'travel' && TRAVEL_TIME_ZONE[field]) {
      return zonedToEpoch(value, travelZone(field, record.direction, venueById.get(record.fromVenueId), venueById.get(record.toVenueId)));
    }
    if (entity === 'car' && field === 'capacity') return Number(value);
    if (entity === 'event' && field === 'is_meal') return value === 'yes';
    if (entity === 'event' && field === 'dietary_supported') return value.split(',').map((s) => s.trim()).filter(Boolean);
    return String(value).trim();
  };
  const find = {
    person: (id) => personById.get(id),
    event: (id) => eventById.get(id),
    travel: (id) => travelById.get(id),
    car: (id) => carById.get(id),
    attendance: (id) => attendance.find((a) => `${a.eventId}|${a.personId}` === id),
  };
  const changes = [];
  rows('Changes').forEach((r, order) => {
    const at = zonedToEpoch(r.at, eventTz);
    const record = find[r.entity]?.(r.entity_id);
    const prop = camel(str(r.field) ?? '');
    if (Number.isNaN(at) || !record || !(prop in record)) { warn(`Changes: dropped "${r.change_id}" (bad time, entity or field)`); return; }
    const value = typed(r.entity, record, r.field, r.new_value);
    if (typeof value === 'number' && Number.isNaN(value)) { warn(`Changes: dropped "${r.change_id}" (bad new value)`); return; }
    changes.push({
      id: str(r.change_id) ?? `change-${order}`, at, author: str(r.author), entity: r.entity, entityId: r.entity_id,
      field: r.field, prop, oldValue: str(r.old_value), newValue: str(r.new_value), value,
      was: typed(r.entity, record, r.field, r.old_value),
      message: str(r.message), audience: ['attendees', 'host', 'both'].includes(r.audience) ? r.audience : 'host', order,
    });
  });
  changes.sort((a, b) => a.at - b.at || a.order - b.order);

  const data = { config, people, venues, events, attendance, travel, cars, changes };
  return { ...data, meta: { source, fetchedAt: Date.now(), warnings, hash: hashOf(data) } };
}

// Small stable hash of the normalized content, used to tell whether the live
// Sheet differs from the bundled snapshot.
function hashOf(value) {
  const text = JSON.stringify(value);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

async function fetchText(fetchFn, url, timeoutMs) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (/^\s*</.test(text)) throw new Error('got a web page, not data');
    return text;
  } finally { if (timer) clearTimeout(timer); }
}

// Resolves to the full dataset, already validated and normalized.
//   options.source       'snapshot' (default, the bundled file) or 'live' (the published Sheet)
//   options.fetch        a fetch function; required in Node, defaults to the browser's
//   options.snapshotUrl  where the bundled snapshot lives
//   options.sheet        { pubBase, gids } to read a different published Sheet
// A 'live' load rejects if any tab cannot be read; the caller keeps the snapshot.
export async function loadOffsite(options = {}) {
  const fetchFn = options.fetch ?? globalThis.fetch?.bind(globalThis);
  if (!fetchFn) throw new Error('loadOffsite needs a fetch function');
  const timeoutMs = options.timeoutMs ?? 8000;
  if ((options.source ?? 'snapshot') === 'snapshot') {
    const text = await fetchText(fetchFn, options.snapshotUrl ?? 'data/snapshot.json', timeoutMs);
    return normalize(expandTabs(JSON.parse(text).tabs), 'snapshot');
  }
  const sheet = options.sheet ?? SHEET;
  const attempts = options.attempts ?? 3; // the published CSV address fails now and then
  const tabs = {};
  await Promise.all(TABS.map(async (name) => {
    const url = `${sheet.pubBase}?gid=${sheet.gids[name]}&single=true&output=csv`;
    let lastError;
    for (let i = 0; i < attempts; i++) {
      try { tabs[name] = csvToRows(await fetchText(fetchFn, url, timeoutMs)); return; } catch (e) { lastError = e; }
    }
    throw new Error(`${name}: ${lastError?.message ?? 'failed'}`);
  }));
  return normalize(tabs, 'live');
}
