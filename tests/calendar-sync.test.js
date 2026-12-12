// Tests for the plain-logic half of apps-script/CalendarSync.gs, run against
// the real dataset. The Google half (Sheet and calendar calls) cannot run here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.js';
import { readTab } from '../tools/lib.mjs';
import { normalize } from '../site/src/source.js';

const code = readFileSync(join(ROOT, 'apps-script', 'CalendarSync.gs'), 'utf8');
const sync = new Function('module', `${code}\nreturn module.exports;`)({ exports: {} });

const TAB_NAMES = ['People', 'Events', 'Attendance', 'Venues', 'Travel', 'Cars', 'Changes', 'Config'];
const sheet = () => Object.fromEntries(TAB_NAMES.map((name) => [name, readTab(name).rows.map((r) => ({ ...r }))]));
const configOf = (tabs) => Object.fromEntries(tabs.Config.map((r) => [r.key, r.value]));
const settings = Object.fromEntries(sync.SYNC_DEFAULTS.map(([key, value]) => [key, value]));

// The calendar as "Set up" leaves it: one tagged entry per live event.
const seeded = (tabs) => sync.seedPayloads({ events: tabs.Events, changes: tabs.Changes, venues: tabs.Venues })
  .map((p, i) => ({ calId: `cal-${i}`, tagId: p.event_id, title: p.title, description: p.description, location: p.location, start: p.start, end: p.end, allDay: false }));
const run = (tabs, calendarEvents, deps) => sync.planSync({
  config: configOf(tabs), settings, events: tabs.Events, changes: tabs.Changes, venues: tabs.Venues, people: tabs.People, calendarEvents,
}, deps);
const writes = (plan) => [plan.newEvents, plan.eventEdits, plan.newChanges, plan.newVenues, plan.newAttendance, plan.tags].map((x) => x.length);
// The Sheet after a plan is applied, read the way the website reads it.
const applied = (tabs, plan) => {
  const next = { ...tabs, Events: [...tabs.Events, ...plan.newEvents], Changes: [...tabs.Changes, ...plan.newChanges],
    Venues: [...tabs.Venues, ...plan.newVenues], Attendance: [...tabs.Attendance, ...plan.newAttendance] };
  for (const x of plan.eventEdits) next.Events = next.Events.map((e) => (e.event_id === x.event_id ? { ...e, [x.field]: x.value } : e));
  return { tabs: next, data: normalize(next, 'live') };
};

test('calendar sync: small helpers', () => {
  assert.equal(sync.addMinutes('2027-04-20T23:59', 1), '2027-04-21T00:00');
  assert.deepEqual([sync.clockWords('2027-04-20T00:05'), sync.clockWords('2027-04-20T12:00'), sync.clockWords('2027-04-20T19:30')], ['12:05 AM', '12:00 PM', '7:30 PM']);
  assert.equal(sync.dayWords('2027-04-21T19:30'), 'Wednesday 21 April');
  assert.equal(sync.plainText('<p>Seated <b>dinner</b>.<br>Jackets &amp; ties.</p>'), 'Seated dinner. Jackets & ties.');
  assert.deepEqual(['Team breakfast', 'Farewell Dinner', 'Rooftop drinks', 'Budget review'].map(sync.guessType), ['breakfast', 'dinner', 'reception', 'session']);
});

test('calendar sync: locations match venues forgivingly, and only when one venue fits', () => {
  const { Venues } = sheet();
  const match = (text) => sync.matchVenue(text, Venues);
  assert.equal(match('Plumwright, Shaw'), 'v-plumwright');
  assert.equal(match('the larkmoor hotel'), 'v-larkmoor');
  assert.equal(match('Hotel Larkmor'), 'v-larkmoor', 'one letter off');
  assert.equal(match('Dinner at Saltmarsh Table, The Wharf, Washington'), 'v-saltmarsh');
  assert.equal(match('1600 Example Avenue NW'), null);
  assert.equal(match(''), null);
  assert.equal(match('Mexico City International Airport'), null, 'an origin airport is never an event venue');
});

test('calendar sync: the seeded calendar holds the events as they stand after every change', () => {
  const tabs = sheet();
  const seed = sync.seedPayloads({ events: tabs.Events, changes: tabs.Changes, venues: tabs.Venues });
  assert.equal(seed.length, 15);
  const dinner = seed.find((p) => p.event_id === 'e-d1-dinner');
  assert.deepEqual([dinner.start, dinner.end, dinner.location], ['2027-04-20T20:00', '2027-04-20T22:00', 'Plumwright, Shaw'], 'the moved time, not the first one');
  assert.equal(seed.find((p) => p.event_id === 'e-d3-breakfast').location, 'Quillmere Global Washington Office, Downtown', 'the moved place');
});

test('calendar sync: a freshly seeded calendar writes nothing', () => {
  const tabs = sheet();
  const plan = run(tabs, seeded(tabs));
  assert.equal(plan.refused, false);
  assert.deepEqual(writes(plan), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(plan.log, []);
});

test('calendar sync: an empty calendar is refused, so it cannot cancel the offsite', () => {
  const tabs = sheet();
  const plan = run(tabs, []);
  assert.equal(plan.refused, true);
  assert.deepEqual(writes(plan), [0, 0, 0, 0, 0, 0]);
  assert.match(plan.log[0].message, /Nothing was changed: the calendar holds none of the 15 events/);
});

test('calendar sync: a moved event becomes Changes rows that the website applies', () => {
  const tabs = sheet();
  const cal = seeded(tabs).map((c) => (c.tagId === 'e-d3-dinner' ? { ...c, start: '2027-04-22T19:00', end: '2027-04-22T21:00' } : c));
  const plan = run(tabs, cal);
  assert.deepEqual(writes(plan), [0, 0, 2, 0, 0, 0]);
  const [start, end] = plan.newChanges;
  assert.deepEqual([start.change_id, start.at, start.author, start.entity, start.entity_id, start.field, start.old_value, start.new_value, start.audience],
    ['ch-20', '2027-04-20T13:45', 'Wren Halloway', 'event', 'e-d3-dinner', 'start', '2027-04-22T18:30', '2027-04-22T19:00', 'both']);
  assert.equal(start.message, 'Closing dinner moved to 7:00 PM. It was 6:30 PM.');
  assert.deepEqual([end.change_id, end.at, end.field, end.new_value, end.audience], ['ch-21', '2027-04-20T13:45', 'end', '2027-04-22T21:00', 'host']);
  assert.ok(!(start.message + end.message).includes(String.fromCharCode(8212)));
  // Through the website's own reader: no row is dropped and the change is there.
  const { tabs: next, data } = applied(tabs, plan);
  assert.deepEqual(data.meta.warnings, []);
  assert.equal(data.changes.filter((c) => c.entityId === 'e-d3-dinner').length, 2);
  // A second sync has nothing more to do.
  assert.deepEqual(writes(run(next, cal)), [0, 0, 0, 0, 0, 0]);
});

test('calendar sync: an edit to an event that already changed lands after the earlier change', () => {
  const tabs = sheet();
  // The opening dinner was moved to 8:00 PM by a scripted change at 3:30 PM on Tuesday.
  const cal = seeded(tabs).map((c) => (c.tagId === 'e-d1-dinner' ? { ...c, start: '2027-04-20T20:30', end: '2027-04-20T22:30' } : c));
  const plan = run(tabs, cal);
  assert.deepEqual(plan.newChanges.map((c) => [c.at, c.field, c.old_value, c.new_value]), [
    ['2027-04-20T15:31', 'start', '2027-04-20T20:00', '2027-04-20T20:30'],
    ['2027-04-20T15:31', 'end', '2027-04-20T22:00', '2027-04-20T22:30'],
  ]);
  const { tabs: next } = applied(tabs, plan);
  assert.equal(sync.effectiveEvents(next.Events, next.Changes)['e-d1-dinner'].start, '2027-04-20T20:30', 'the calendar edit wins');
  assert.deepEqual(writes(run(next, cal)), [0, 0, 0, 0, 0, 0]);
});

test('calendar sync: a new place for an event is a venue_id change', () => {
  const tabs = sheet();
  const cal = seeded(tabs).map((c) => (c.tagId === 'e-d2-dinner' ? { ...c, location: 'fennel yard' } : c));
  const plan = run(tabs, cal);
  assert.deepEqual(plan.newChanges.map((c) => [c.field, c.old_value, c.new_value, c.message]),
    [['venue_id', 'v-saltmarsh', 'v-fennel-yard', 'Team dinner at the Wharf moves to Fennel Yard, Georgetown.']]);
});

test('calendar sync: a deleted event is cancelled, never removed, and comes back when restored', () => {
  const tabs = sheet();
  const full = seeded(tabs);
  const plan = run(tabs, full.filter((c) => c.tagId !== 'e-d3-roundtable'));
  assert.deepEqual(writes(plan), [0, 0, 1, 0, 0, 0]);
  assert.deepEqual([plan.newChanges[0].entity_id, plan.newChanges[0].field, plan.newChanges[0].old_value, plan.newChanges[0].new_value, plan.newChanges[0].message],
    ['e-d3-roundtable', 'status', 'tentative', 'cancelled', 'Client roundtable is cancelled.']);
  const { tabs: next, data } = applied(tabs, plan);
  assert.equal(next.Events.length, tabs.Events.length, 'no row is removed');
  assert.deepEqual(data.meta.warnings, []);
  assert.deepEqual(writes(run(next, full.filter((c) => c.tagId !== 'e-d3-roundtable'))), [0, 0, 0, 0, 0, 0], 'it is not cancelled twice');
  const back = run(next, full);
  assert.deepEqual(back.newChanges.map((c) => [c.field, c.old_value, c.new_value, c.at, c.message]),
    [['status', 'cancelled', 'tentative', '2027-04-20T13:46', 'Client roundtable is back on.']]);
});

test('calendar sync: a new calendar event becomes an Events row with everyone on it', () => {
  const tabs = sheet();
  const cal = [...seeded(tabs), { calId: 'new-1', tagId: '', title: 'Farewell breakfast', description: '<i>Coffee</i> and goodbyes.', location: 'Hotel Sablewood', start: '2027-04-23T07:00', end: '2027-04-23T07:45', allDay: false }];
  const plan = run(tabs, cal);
  assert.deepEqual(writes(plan), [1, 0, 0, 0, 12, 1]);
  assert.deepEqual(plan.newEvents[0], {
    event_id: 'e-cal-farewell-breakfast', title: 'Farewell breakfast', description: 'Coffee and goodbyes.', start: '2027-04-23T07:00', end: '2027-04-23T07:45',
    time_zone: '', venue_id: 'v-sablewood', status: 'confirmed', type: 'breakfast', is_meal: 'yes', dietary_supported: '',
  });
  assert.deepEqual(plan.tags, [{ calId: 'new-1', eventId: 'e-cal-farewell-breakfast' }]);
  assert.ok(plan.newAttendance.every((a) => a.response === 'accepted' && a.role === 'attendee'));
  const { tabs: next, data } = applied(tabs, plan);
  assert.deepEqual(data.meta.warnings, []);
  assert.equal(data.events.length, 16);
  // Once the calendar event carries its tag, the next sync is quiet.
  const tagged = cal.map((c) => (c.calId === 'new-1' ? { ...c, tagId: 'e-cal-farewell-breakfast' } : c));
  assert.deepEqual(writes(run(next, tagged)), [0, 0, 0, 0, 0, 0]);
});

test('calendar sync: an unknown location is looked up, added and flagged, or held back', () => {
  const tabs = sheet();
  const extra = (location, more = {}) => [...seeded(tabs), { calId: 'new-2', tagId: '', title: 'Strategy session', description: '', location, start: '2027-04-21T13:00', end: '2027-04-21T13:45', allDay: false, ...more }];
  const asked = [];
  const near = { geocode: (address) => { asked.push(address); return { lat: 38.90321, lng: -77.03911, neighborhood: 'Golden Triangle' }; } };
  const plan = run(tabs, extra('1200 Example Street NW, Washington, DC'), near);
  assert.deepEqual(asked, ['1200 Example Street NW, Washington, DC']);
  assert.deepEqual(plan.newVenues, [{ venue_id: 'v-1200-example-street-nw', name: '1200 Example Street NW', type: 'office', code: '', neighborhood: 'Golden Triangle',
    city: 'Washington, United States', lat: '38.9032', lng: '-77.0391', time_zone: 'America/New_York' }]);
  assert.equal(plan.newEvents[0].venue_id, 'v-1200-example-street-nw');
  assert.match(plan.log.find((x) => x.level === 'warn').message, /Added the venue "1200 Example Street NW" from a map lookup/);
  assert.deepEqual(applied(tabs, plan).data.meta.warnings, []);

  const far = run(tabs, extra('Somewhere in Baltimore'), { geocode: () => ({ lat: 39.29, lng: -76.61, neighborhood: '' }) });
  assert.deepEqual(writes(far), [0, 0, 0, 0, 0, 0]);
  assert.match(far.log[0].message, /was not copied, because the location "Somewhere in Baltimore" was found \d+ km from the other venues/);

  const none = run(tabs, extra('Fennel Yrd Annexe'), { geocode: () => null });
  assert.deepEqual([writes(none), none.log[0].level], [[0, 0, 0, 0, 0, 0], 'held']);
  assert.match(run(tabs, extra('')).log[0].message, /because it has no location/);
  assert.match(run(tabs, extra('Plumwright', { start: '2027-05-03T13:00', end: '2027-05-03T14:00' })).log[0].message, /outside the offsite dates/);
  assert.match(run(tabs, extra('Plumwright', { allDay: true })).log[0].message, /all-day event/);
});

test('calendar sync: a renamed event edits the Events row and writes no change row', () => {
  const tabs = sheet();
  const cal = seeded(tabs).map((c) => (c.tagId === 'e-d2-regions' ? { ...c, title: 'Regional outlooks, part one' } : c));
  const plan = run(tabs, cal);
  assert.deepEqual(writes(plan), [0, 1, 0, 0, 0, 0]);
  assert.deepEqual(plan.eventEdits, [{ event_id: 'e-d2-regions', field: 'title', value: 'Regional outlooks, part one' }]);
});
