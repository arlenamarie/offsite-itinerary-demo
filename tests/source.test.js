import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, csvToRows, normalize, loadOffsite } from '../site/src/source.js';
import { zonedToEpoch, offsetAt, hoursAhead, aheadWords, fmtTime, fmtDay, durationWords, icsUtc } from '../site/src/time.js';
import { loadSnapshot, loadLive, diskFetch, dc } from './helpers.js';

test('CSV: quotes, commas, doubled quotes and line endings', () => {
  const rows = parseCsv('a,b,c\r\n"x, y","say ""hi""",\n"two\nlines",2,3\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['x, y', 'say "hi"', ''], ['two\nlines', '2', '3']]);
});

test('CSV: rows are keyed by header, so column order does not matter', () => {
  assert.deepEqual(csvToRows('b,a\n2,1\n'), csvToRows('a,b\n1,2\n'));
});

test('time: local wall time converts in each zone', () => {
  assert.equal(new Date(zonedToEpoch('2027-04-20T19:30', 'America/New_York')).toISOString(), '2027-04-20T23:30:00.000Z');
  assert.equal(new Date(zonedToEpoch('2027-04-20T02:10', 'Asia/Kolkata')).toISOString(), '2027-04-19T20:40:00.000Z');
  assert.equal(new Date(zonedToEpoch('2027-04-20T10:20', 'Europe/London')).toISOString(), '2027-04-20T09:20:00.000Z');
  assert.equal(new Date(zonedToEpoch('2027-04-20T07:10', 'America/Mexico_City')).toISOString(), '2027-04-20T13:10:00.000Z');
});

test('time: daylight saving comes from the date, not a fixed offset', () => {
  assert.equal(offsetAt(zonedToEpoch('2027-01-15T12:00', 'America/New_York'), 'America/New_York'), -5 * 3600000);
  assert.equal(offsetAt(zonedToEpoch('2027-04-20T12:00', 'America/New_York'), 'America/New_York'), -4 * 3600000);
});

test('time: accepts the form Google Sheets rewrites date-times into', () => {
  assert.equal(zonedToEpoch('2027-04-20 6:50', 'America/New_York'), zonedToEpoch('2027-04-20T06:50', 'America/New_York'));
  assert.equal(zonedToEpoch('2027-04-20 16:25:00', 'America/New_York'), zonedToEpoch('2027-04-20T16:25', 'America/New_York'));
});

test('time: rejects text that is not a real date-time', () => {
  for (const bad of ['', 'tomorrow', '2027-02-30T10:00', '2027-04-20T25:00', '2027-04-20']) assert.ok(Number.isNaN(zonedToEpoch(bad, 'America/New_York')), bad);
});

test('time: home zone in words relative to DC', () => {
  const t = dc('2027-04-20T12:00');
  assert.equal(aheadWords(hoursAhead('Asia/Tokyo', 'America/New_York', t)), '13 hours ahead');
  assert.equal(aheadWords(hoursAhead('Asia/Kolkata', 'America/New_York', t)), '9.5 hours ahead');
  assert.equal(aheadWords(hoursAhead('America/Chicago', 'America/New_York', t)), '1 hour behind');
  assert.equal(aheadWords(hoursAhead('America/Toronto', 'America/New_York', t)), 'same time');
});

test('time: display helpers', () => {
  const t = dc('2027-04-20T08:00');
  assert.equal(fmtTime(t, 'America/New_York'), '8:00 AM');
  assert.equal(fmtTime(t, 'Asia/Tokyo'), '9:00 PM');
  assert.equal(fmtDay(t, 'America/New_York'), 'Tue 20 Apr');
  assert.equal(durationWords(175 * 60000), '2 h 55 min');
  assert.equal(icsUtc(t), '20270420T120000Z');
});

test('source: the snapshot loads clean', async () => {
  const data = await loadSnapshot();
  assert.deepEqual(data.meta.warnings, []);
  assert.equal(data.meta.source, 'snapshot');
  assert.deepEqual([data.people.length, data.events.length, data.attendance.length, data.venues.length, data.travel.length, data.cars.length, data.changes.length], [12, 15, 157, 23, 23, 6, 19]);
  assert.deepEqual([data.travel.filter((t) => t.direction === 'arrive').length, data.travel.filter((t) => t.direction === 'depart').length], [12, 11], 'one person stays on');
  const home = data.travel.find((t) => t.id === 't-junkai-home');
  assert.deepEqual([home.carDepart, home.checkedOut, home.carArrive, home.checkedIn], [dc('2027-04-23T07:20'), dc('2027-04-23T07:05'), dc('2027-04-23T08:15'), null], 'hotel-side times are Washington time');
  assert.equal(new Date(home.schedArrive).toISOString(), '2027-04-24T10:00:00.000Z', 'lands 6:00 PM Saturday, Singapore time');
  assert.equal(data.config.firmName, 'Quillmere Global');
  assert.equal(data.config.stagedMoment, dc('2027-04-20T13:45'));
});

test('source: the contract holds (epoch times, null for blanks, sorted changes)', async () => {
  const data = await loadSnapshot();
  const tanvi = data.people.find((p) => p.id === 'p-tanvi');
  assert.deepEqual(tanvi.dietary, []);
  assert.deepEqual(data.people.find((p) => p.id === 'p-imogen').dietary, ['vegetarian', 'no shellfish'], 'several preferences');
  const flight = data.travel.find((t) => t.id === 't-sayuri');
  assert.equal(flight.estArrive, null);
  assert.equal(typeof flight.schedDepart, 'number');
  assert.ok(flight.schedDepart < flight.schedArrive, 'Tokyo departure reads in Tokyo time, arrival in DC time');
  assert.deepEqual(data.changes.map((c) => c.at), data.changes.map((c) => c.at).slice().sort((a, b) => a - b));
  assert.deepEqual(data.events.find((e) => e.id === 'e-d2-dinner').dietarySupported, ['vegetarian', 'pescatarian', 'no shellfish']);
});

test('source: the live Sheet path gives the same data as the snapshot', async () => {
  const [snap, live] = await Promise.all([loadSnapshot(), loadLive()]);
  assert.equal(live.meta.source, 'live');
  assert.equal(live.meta.hash, snap.meta.hash);
});

test('source: a failing Sheet rejects, so the caller keeps the snapshot', async () => {
  const flaky = async (url) => (url.includes('gid=127450045') ? { ok: false, status: 401, text: async () => '<html>' } : diskFetch(url));
  await assert.rejects(loadOffsite({ fetch: flaky, source: 'live', attempts: 2 }), /Events/);
});

test('source: a tab that fails once is retried', async () => {
  let calls = 0;
  const once = async (url) => (url.includes('gid=1905004500') && calls++ === 0 ? { ok: false, status: 400, text: async () => '' } : diskFetch(url));
  const data = await loadOffsite({ fetch: once, source: 'live' });
  assert.equal(data.cars.length, 6);
});

test('source: bad rows are dropped and reported, never thrown', () => {
  const data = normalize({
    Config: [{ key: 'event_tz', value: 'America/New_York' }],
    Venues: [{ venue_id: 'v-ok', name: 'Ok', type: 'office', lat: '38.9', lng: '-77.0', time_zone: 'America/New_York' }, { venue_id: 'v-bad', name: 'No coordinates', lat: '', lng: '' }],
    People: [{ person_id: 'p-a', full_name: 'A Person', home_tz: 'Not/AZone', hotel_venue_id: 'v-missing' }],
    Events: [{ event_id: 'e-bad', start: 'soon', end: 'later', venue_id: 'v-ok' }, { event_id: 'e-ok', start: '2027-04-20T10:00', end: '2027-04-20T11:00', venue_id: 'v-ok' }],
    Attendance: [{ event_id: 'e-ok', person_id: 'p-a', response: 'accepted' }, { event_id: 'e-gone', person_id: 'p-a' }],
    Travel: [], Cars: [],
    Changes: [{ change_id: 'c1', at: '2027-04-20T09:00', entity: 'event', entity_id: 'e-nope', field: 'start', new_value: '2027-04-20T12:00' }],
  });
  assert.equal(data.venues.length, 1);
  assert.equal(data.events.length, 1);
  assert.equal(data.attendance.length, 1);
  assert.equal(data.changes.length, 0);
  assert.equal(data.people[0].hotelVenueId, null);
  assert.ok(data.meta.warnings.length >= 6, data.meta.warnings.join(' | '));
});
