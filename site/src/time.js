// Time zone helpers. Everything uses the browser's (or Node's) Intl data with
// IANA zone names, so daylight saving is right for the actual dates. There are
// no fixed offsets anywhere in the code.

const partsFmt = new Map();
function partsFormatter(tz) {
  if (!partsFmt.has(tz)) {
    partsFmt.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    }));
  }
  return partsFmt.get(tz);
}

export function isValidZone(tz) {
  try { partsFormatter(tz); return true; } catch { return false; }
}

// Wall-clock parts of an instant in a zone.
export function partsAt(ms, tz) {
  const p = Object.fromEntries(partsFormatter(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second, weekday: p.weekday };
}

// Offset of a zone from UTC, in milliseconds, at an instant.
export function offsetAt(ms, tz) {
  const p = partsAt(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

// Accepts "2027-04-20T19:30" and also what Google Sheets turns that into when
// it converts a cell to a date ("2027-04-20 19:30", "2027-04-20 7:30:00").
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::\d{2})?$/;

// Local wall time in an IANA zone -> epoch milliseconds. NaN if not a real time.
export function zonedToEpoch(local, tz) {
  const m = LOCAL_RE.exec(String(local ?? '').trim());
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "8:00 AM"
export function fmtTime(ms, tz) {
  const p = partsAt(ms, tz);
  const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${h}:${String(p.minute).padStart(2, '0')} ${p.hour < 12 ? 'AM' : 'PM'}`;
}
// "Tue 20 Apr"
export function fmtDay(ms, tz) {
  const p = partsAt(ms, tz);
  return `${p.weekday} ${p.day} ${MONTHS[p.month - 1]}`;
}
// "2027-04-20", for grouping by local day
export function dayKey(ms, tz) {
  const p = partsAt(ms, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
// "14:05" in 24 hour form, for comparing against a HH:MM threshold
export function hhmm(ms, tz) {
  const p = partsAt(ms, tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

// Hours a home zone is ahead of (positive) or behind (negative) another zone.
export function hoursAhead(homeTz, otherTz, ms) {
  return (offsetAt(ms, homeTz) - offsetAt(ms, otherTz)) / 3600000;
}
// "13 hours ahead", "9.5 hours ahead", "1 hour behind", "same time"
export function aheadWords(hours) {
  if (hours === 0) return 'same time';
  const n = Math.abs(hours);
  return `${n} ${n === 1 ? 'hour' : 'hours'} ${hours > 0 ? 'ahead' : 'behind'}`;
}
// "2 h 55 min", "40 min"
export function durationWords(ms) {
  const min = Math.round(Math.abs(ms) / 60000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}
// Stamp for .ics files: 20270420T233000Z
export function icsUtc(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}
