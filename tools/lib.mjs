// Shared helpers for the tools. No dependencies; Node 20 or later.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SHEET_DIR = join(ROOT, 'data', 'sheet');

// Tab name -> the columns SPEC.md section 6 requires. Headers are matched by
// name, so the order here is documentation only.
export const HEADERS = {
  People: ['person_id', 'full_name', 'preferred_name', 'email', 'title', 'firm_role', 'home_city',
    'home_tz', 'ask_me_about', 'avatar', 'rsvp_status', 'dietary', 'hotel_venue_id'],
  Events: ['event_id', 'title', 'description', 'start', 'end', 'time_zone', 'venue_id', 'status',
    'type', 'is_meal', 'dietary_supported'],
  Attendance: ['event_id', 'person_id', 'response', 'role'],
  Venues: ['venue_id', 'name', 'type', 'code', 'neighborhood', 'city', 'lat', 'lng', 'time_zone'],
  Travel: ['travel_id', 'person_id', 'mode', 'carrier', 'number', 'from_venue_id', 'to_venue_id',
    'sched_depart', 'sched_arrive', 'est_depart', 'est_arrive', 'car_id', 'car_depart', 'checked_in',
    'direction', 'checked_out', 'car_arrive'],
  Cars: ['car_id', 'label', 'vehicle', 'capacity', 'driver_name'],
  Changes: ['change_id', 'at', 'author', 'entity', 'entity_id', 'field', 'old_value', 'new_value',
    'message', 'audience'],
  Config: ['key', 'value'],
};
export const TABS = Object.keys(HEADERS);

// RFC 4180 CSV: quoted fields, doubled quotes, commas and line breaks inside
// quotes, LF or CRLF line endings. Returns an array of string arrays.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // byte order mark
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

// Reads one tab. Returns { headers, rows, problems }, where rows are plain
// objects keyed by header and problems lists shape errors (never throws on
// bad rows).
export function readTab(name, dir = SHEET_DIR) {
  const problems = [];
  const table = parseCsv(readFileSync(join(dir, `${name}.csv`), 'utf8'));
  const headers = table[0] ?? [];
  for (const h of HEADERS[name]) {
    if (!headers.includes(h)) problems.push(`${name}: missing column "${h}"`);
  }
  const rows = [];
  table.slice(1).forEach((cells, i) => {
    if (cells.length !== headers.length) {
      problems.push(`${name} row ${i + 2}: ${cells.length} cells, expected ${headers.length}`);
    }
    rows.push(Object.fromEntries(headers.map((h, c) => [h, (cells[c] ?? '').trim()])));
  });
  return { headers, rows, problems };
}

export function readAllTabs(dir = SHEET_DIR) {
  const tabs = {};
  const problems = [];
  for (const name of TABS) {
    const t = readTab(name, dir);
    tabs[name] = t.rows;
    problems.push(...t.problems);
  }
  return { tabs, problems };
}

export function isValidZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// Offset of a zone from UTC, in milliseconds, at a given instant.
export function offsetAt(ms, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// "2027-04-20T19:30" read as wall time in an IANA zone -> epoch milliseconds.
// Returns NaN if the text is not a real date-time.
export function zonedToEpoch(local, tz) {
  const m = LOCAL_RE.exec(local);
  if (!m) return NaN;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(asUtc);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) return NaN;
  const first = offsetAt(asUtc, tz);
  let t = asUtc - first;
  const second = offsetAt(t, tz);
  if (second !== first) t = asUtc - second;
  return t;
}
