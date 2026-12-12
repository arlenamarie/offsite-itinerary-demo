import { test } from 'node:test';
import assert from 'node:assert/strict';
import { departuresBoard, planAt, eventStartFor, stateAt, positionsAt, arrivalsBoard, exceptionsAt, changeLog, itineraryFor, toICS, agenda, attendeeNotice, cityFrame, bearing, playbackRange, arcPoint } from '../site/src/model.js';
import { normalize, expandTabs } from '../site/src/source.js';
import { loadSnapshot, dc } from './helpers.js';

const data = await loadSnapshot();
const STAGED = data.config.stagedMoment;
const types = (list, phase) => list.filter((x) => !phase || x.phase === phase).map((x) => x.type);

test('stateAt: base data before any change', () => {
  const s = stateAt(data, dc('2027-04-20T08:00'));
  assert.equal(s.applied.length, 0);
  assert.equal(s.event.get('e-d1-dinner').start, dc('2027-04-20T19:30'));
  assert.equal(s.travelById.get('t-ximena').estArrive, null);
});

test('stateAt: a change applies from its own minute onward', () => {
  assert.equal(stateAt(data, dc('2027-04-20T15:29')).event.get('e-d1-dinner').start, dc('2027-04-20T19:30'));
  const s = stateAt(data, dc('2027-04-20T15:30'));
  assert.equal(s.event.get('e-d1-dinner').start, dc('2027-04-20T20:00'));
  assert.equal(s.event.get('e-d1-dinner').end, dc('2027-04-20T22:00'));
  assert.equal(s.edits.get('event:e-d1-dinner').count, 2);
});

test('stateAt: typed values (times in the right zone, numbers, ids)', () => {
  const s = stateAt(data, dc('2027-04-20T14:00'));
  const x = s.travelById.get('t-ximena');
  assert.equal(x.estArrive, dc('2027-04-20T16:25'));
  assert.equal(new Date(x.estDepart).toISOString(), '2027-04-20T16:05:00.000Z', '10:05 in Mexico City');
  assert.equal(s.car.get('c-4').capacity, 3);
  assert.equal(s.travelById.get('t-rafael').carId, 'c-6');
});

test('stateAt: base records keep their original values, and scrubbing back works', () => {
  stateAt(data, Infinity);
  assert.equal(data.events.find((e) => e.id === 'e-d1-dinner').start, dc('2027-04-20T19:30'));
  assert.equal(data.cars.find((c) => c.id === 'c-4').capacity, 5);
  assert.equal(stateAt(data, dc('2027-04-20T08:00')).car.get('c-4').capacity, 5);
  assert.equal(stateAt(data, dc('2027-04-20T13:45')), stateAt(data, dc('2027-04-20T13:50')), 'same change count, same state object');
});

test('exceptions: all seven types are present at the staged moment', () => {
  const ex = exceptionsAt(data, STAGED);
  assert.deepEqual([...new Set(types(ex))].sort(), ['delayed', 'dietary', 'emptySeats', 'overCapacity', 'tightRun', 'tzShift', 'unconfirmed']);
  assert.equal(ex[0].phase, 'open');
  assert.ok(ex.every((x, i) => i === 0 || !(ex[i - 1].phase === 'past' && x.phase === 'open')), 'open before past');
});

test('exceptions: delayed arrival, escalated when it misses the first accepted event', () => {
  assert.ok(!types(exceptionsAt(data, dc('2027-04-20T08:00'))).includes('delayed'));
  const d = exceptionsAt(data, STAGED).find((x) => x.type === 'delayed');
  assert.deepEqual(d.people, ['p-ximena']);
  assert.equal(d.escalated, true);
  assert.equal(d.eventId, 'e-d1-americas');
  assert.equal(d.severity, 1);
  assert.match(d.title, /2 h 55 min/);
  assert.equal(exceptionsAt(data, dc('2027-04-20T18:10')).find((x) => x.type === 'delayed').phase, 'past');
});

test('exceptions: a delay under the threshold is not flagged, and one that misses nothing is not escalated', () => {
  const tabs = JSON.parse(JSON.stringify(rawTabs));
  tabs.Changes = [
    { change_id: 'a', at: '2027-04-20T08:00', author: 'x', entity: 'travel', entity_id: 't-callum', field: 'est_arrive', old_value: '', new_value: '2027-04-20T13:50', message: 'm', audience: 'host' },
    { change_id: 'b', at: '2027-04-20T08:00', author: 'x', entity: 'travel', entity_id: 't-imogen', field: 'est_arrive', old_value: '', new_value: '2027-04-20T14:10', message: 'm', audience: 'host' },
  ];
  const d = exceptionsAt(normalize(tabs), dc('2027-04-20T09:00')).filter((x) => x.type === 'delayed');
  assert.deepEqual(d.map((x) => [x.people[0], x.escalated]), [['p-imogen', false]]);
});

test('exceptions: unconfirmed RSVP and unanswered invitations inside the window', () => {
  const at = (local) => exceptionsAt(data, dc(local)).filter((x) => x.type === 'unconfirmed').map((x) => `${x.people[0]}:${x.eventId ?? 'rsvp'}`).sort();
  assert.deepEqual(at('2027-04-20T13:45'), ['p-dashiell:rsvp', 'p-junkai:e-d2-breakfast', 'p-sayuri:e-d1-dinner']);
  assert.deepEqual(at('2027-04-19T18:00'), ['p-dashiell:rsvp'], 'dinner is more than 24 hours away');
  assert.deepEqual(at('2027-04-20T16:10'), ['p-junkai:e-d2-breakfast'], 'Dash confirmed and Sayuri accepted');
  assert.deepEqual(at('2027-04-21T14:30'), ['p-makena:e-d3-roundtable']);
});

test('exceptions: car over capacity appears with the vehicle swap and clears when a rider moves', () => {
  const over = (local) => exceptionsAt(data, dc(local)).filter((x) => x.type === 'overCapacity');
  assert.equal(over('2027-04-20T12:49').length, 0);
  const x = over('2027-04-20T12:50')[0];
  assert.equal(x.carId, 'c-4');
  assert.equal(x.people.length, 4);
  assert.equal(x.phase, 'open');
  assert.equal(over('2027-04-20T14:00').length, 0);
});

test('exceptions: car with empty seats uses the Config threshold', () => {
  const e = exceptionsAt(data, dc('2027-04-20T10:00')).filter((x) => x.type === 'emptySeats');
  assert.deepEqual(e.map((x) => [x.carId, x.phase]), [['c-1', 'open']]);
  assert.equal(exceptionsAt(data, STAGED).find((x) => x.type === 'emptySeats').phase, 'past');
  const tabs = JSON.parse(JSON.stringify(rawTabs));
  tabs.Config.find((r) => r.key === 'car_empty_seats_flag').value = '2';
  const strict = exceptionsAt(normalize(tabs), dc('2027-04-20T08:00')).filter((x) => x.type === 'emptySeats');
  assert.ok(strict.length > 1, 'with a threshold of 2, solo riders in sedans are flagged too');
});

test('exceptions: with several preferences, a meal must cover every one', () => {
  const only = (d) => exceptionsAt(d, STAGED).filter((x) => x.type === 'dietary' && x.people[0] === 'p-imogen');
  assert.equal(only(data).length, 0, 'vegetarian and no shellfish are both covered at every meal');
  const changed = { ...data, people: data.people.map((p) => (p.id === 'p-imogen' ? { ...p, dietary: ['vegetarian', 'vegan'] } : p)) };
  const found = only(changed);
  assert.deepEqual(found.map((x) => x.eventId), ['e-d2-dinner']);
  assert.match(found[0].title, /^No vegan option at/);
  assert.match(found[0].detail, /(vegetarian, vegan)/);
});

test('exceptions: dietary conflict only for an accepted meal that lacks the option', () => {
  const d = exceptionsAt(data, STAGED).filter((x) => x.type === 'dietary');
  assert.deepEqual(d.map((x) => [x.people[0], x.eventId]), [['p-callum', 'e-d2-dinner']]);
  assert.match(d[0].title, /No vegan option/);
});

test('exceptions: long time zone shift needs a big shift, an early session, and under 24 hours', () => {
  const z = exceptionsAt(data, STAGED).filter((x) => x.type === 'tzShift').map((x) => x.people[0]).sort();
  assert.deepEqual(z, ['p-sayuri', 'p-tanvi'], 'Jun Kai lands more than 24 hours before; Makena is 7 hours ahead');
  assert.ok(exceptionsAt(data, dc('2027-04-21T09:00')).filter((x) => x.type === 'tzShift').every((x) => x.phase === 'past'));
});

test('arrivals board: status follows the playhead and uses estimated times', () => {
  const board = arrivalsBoard(data, STAGED);
  const status = Object.fromEntries(board.rows.map((r) => [r.personId, r.status]));
  assert.equal(status['p-isadora'], 'checkedin');
  assert.equal(status['p-rafael'], 'landed');
  assert.equal(status['p-delphine'], 'transit');
  assert.equal(status['p-theo'], 'transit');
  assert.equal(status['p-ximena'], 'transit');
  assert.equal(board.rows.find((r) => r.personId === 'p-theo').label, 'On the train');
  const x = board.rows.find((r) => r.personId === 'p-ximena');
  assert.deepEqual([x.delayed, x.delayMin, x.eta], [true, 175, dc('2027-04-20T16:25')]);
  assert.equal(arrivalsBoard(data, dc('2027-04-20T14:30')).rows.find((r) => r.personId === 'p-callum').status, 'enroute');
  assert.ok(arrivalsBoard(data, dc('2027-04-19T12:00')).rows.every((r) => r.status === 'scheduled'));
  assert.ok(arrivalsBoard(data, dc('2027-04-21T09:00')).rows.every((r) => r.status === 'checkedin'));
});

test('change log: only changes up to the playhead, newest first, in plain words', () => {
  assert.equal(changeLog(data, dc('2027-04-20T08:00')).length, 0);
  const log = changeLog(data, dc('2027-04-20T15:30'));
  assert.equal(log.length, 10);
  assert.equal(log[0].id, 'ch-10');
  const moved = log.find((c) => c.id === 'ch-09');
  assert.deepEqual([moved.subject, moved.field, moved.from, moved.to], ['Opening dinner', 'start', '7:30 PM Tue', '8:00 PM Tue']);
  const car = log.find((c) => c.id === 'ch-07');
  assert.deepEqual([car.subject, car.from, car.to], ["Rafael's flight", 'Car 4', 'Car 6']);
});

test('attendee notice: newest attendee-facing change, removed by dismissing or scrubbing back', () => {
  assert.equal(attendeeNotice(data, dc('2027-04-20T13:45')), null, 'the delay rows are host only');
  assert.equal(attendeeNotice(data, dc('2027-04-20T14:05')).id, 'ch-07');
  assert.equal(attendeeNotice(data, dc('2027-04-20T16:00')).id, 'ch-09');
  assert.equal(attendeeNotice(data, dc('2027-04-20T16:00'), new Set(['ch-09'])).id, 'ch-07');
});

test('agenda: an edited event reports what it used to be', () => {
  const dinner = agenda(data, dc('2027-04-20T16:00')).find((x) => x.event.id === 'e-d1-dinner');
  assert.deepEqual(dinner.edits.map((e) => [e.prop, e.was]), [['start', '7:30 PM Tue'], ['end', '9:30 PM Tue']]);
  const breakfast = agenda(data, dc('2027-04-22T07:00')).find((x) => x.event.id === 'e-d3-breakfast');
  assert.equal(breakfast.venue.id, 'v-office');
  assert.deepEqual(breakfast.edits.map((e) => e.was), ['The Larkmoor Hotel']);
  assert.equal(agenda(data, STAGED).length, 15);
});

test('tapping an event lands on its start as the plan stands at that moment', () => {
  assert.equal(eventStartFor(data, 'e-d1-dinner', STAGED), dc('2027-04-20T20:00'), 'moved from 7:30 PM later that afternoon');
  assert.equal(eventStartFor(data, 'e-d1-reception', STAGED), dc('2027-04-20T18:00'));
  assert.equal(eventStartFor(data, 'e-d1-dinner', dc('2027-04-22T12:00')), dc('2027-04-20T20:00'));
});

test('positions: origin, in flight, arrival point, hotel, then event venues', () => {
  const where = (local, id) => positionsAt(data, dc(local)).find((p) => p.personId === id);
  assert.equal(where('2027-04-19T08:00', 'p-junkai').venueId, 'v-sin');
  const flying = where('2027-04-19T20:00', 'p-junkai');
  assert.deepEqual([flying.moving, flying.mode, flying.toVenueId], [true, 'flight', 'v-iad']);
  assert.equal(where('2027-04-20T08:00', 'p-junkai').venueId, 'v-iad');
  assert.equal(where('2027-04-20T09:00', 'p-junkai').mode, 'car');
  assert.equal(where('2027-04-20T12:00', 'p-junkai').venueId, 'v-larkmoor');
  assert.equal(where('2027-04-20T18:30', 'p-junkai').venueId, 'v-ashgrove');
  assert.equal(where('2027-04-21T09:00', 'p-junkai').venueId, 'v-office');
  assert.equal(where('2027-04-21T16:00', 'p-junkai').venueId, 'v-sablewood', 'operating model breakout');
  assert.equal(where('2027-04-21T16:00', 'p-imogen').venueId, 'v-office', 'private markets breakout');
  assert.equal(where('2027-04-22T23:30', 'p-junkai').venueId, 'v-larkmoor');
  assert.equal(positionsAt(data, STAGED).length, 12);
});

test('positions: the delayed traveler is still in the air at the staged moment and skips the missed session', () => {
  const x = positionsAt(data, STAGED).find((p) => p.personId === 'p-ximena');
  assert.equal(x.mode, 'flight');
  const later = positionsAt(data, dc('2027-04-20T16:40')).find((p) => p.personId === 'p-ximena');
  assert.equal(later.venueId, 'v-iad');
});

test('arcs bow north and start and end on the venues', () => {
  const a = { lat: 51.47, lng: -0.45 };
  const b = { lat: 39.18, lng: -76.67 };
  assert.deepEqual(arcPoint(a, b, 0), a);
  assert.deepEqual(arcPoint(a, b, 1), b);
  assert.ok(arcPoint(a, b, 0.5).lat > (a.lat + b.lat) / 2);
  assert.ok(arcPoint(a, b, 0.5, 'flight').lat > arcPoint(a, b, 0.5, 'train').lat, 'flights bulge more');
});

test('city frame: DCA and Union Station fit, IAD and BWI do not', () => {
  const frame = cityFrame(data);
  for (const id of ['v-dca', 'v-was', 'v-larkmoor', 'v-office', 'v-fennel-yard']) assert.ok(frame.venueIds.has(id), id);
  for (const id of ['v-iad', 'v-bwi', 'v-lhr', 'v-nyp']) assert.ok(!frame.venueIds.has(id), id);
});

test('bearings are true compass directions from the city', () => {
  const from = cityFrame(data).center;
  const to = (id) => Math.round(bearing(from, data.venues.find((v) => v.id === id)));
  assert.ok(to('v-hnd') > 320 && to('v-hnd') < 340, `Tokyo arrives from the north-northwest, got ${to('v-hnd')}`);
  assert.ok(to('v-lhr') > 40 && to('v-lhr') < 60, `London from the northeast, got ${to('v-lhr')}`);
  assert.ok(to('v-gru') > 130 && to('v-gru') < 160, `Sao Paulo from the southeast, got ${to('v-gru')}`);
  assert.ok(to('v-iad') > 260 && to('v-iad') < 290, `Dulles is to the west, got ${to('v-iad')}`);
});

test('edge queue: wait on the edge, then come in during the last minutes of a leg', () => {
  const where = (local, id) => positionsAt(data, dc(local)).find((p) => p.personId === id);
  // Callum: Toronto to DCA (in the frame), lands 1:40 PM, car to the hotel.
  const before = where('2027-04-20T09:00', 'p-callum');
  assert.deepEqual([before.edge, before.moving, before.nextMode, before.eta], [true, false, 'flight', dc('2027-04-20T13:40')]);
  const flying = where('2027-04-20T13:00', 'p-callum');
  assert.deepEqual([flying.edge, flying.moving, flying.mode, flying.enter], [true, true, 'flight', null]);
  assert.equal(flying.bearing, before.bearing, 'still at the bearing of Toronto');
  const landing = where('2027-04-20T13:30', 'p-callum');
  assert.equal(landing.edge, false);
  assert.ok(landing.enter.p > 0 && landing.enter.p < 1);
  assert.deepEqual([landing.lat, landing.lng], [38.8512, -77.0402], 'heading for DCA');
  assert.deepEqual([where('2027-04-20T14:00', 'p-callum').venueId, where('2027-04-20T14:00', 'p-callum').edge], ['v-dca', false]);
  // Jun Kai: Singapore to IAD (outside the frame), car at 8:35 AM, hotel 9:30 AM.
  const air = where('2027-04-20T05:00', 'p-junkai');
  const landed = where('2027-04-20T08:00', 'p-junkai');
  assert.deepEqual([landed.edge, landed.venueId, landed.nextMode, landed.eta], [true, 'v-iad', 'car', dc('2027-04-20T09:30')]);
  assert.ok(Math.abs(air.bearing - landed.bearing) > 40, 'the badge moves round from the Singapore bearing to the Dulles bearing');
  const car = where('2027-04-20T08:50', 'p-junkai');
  assert.deepEqual([car.edge, car.mode], [true, 'car']);
  assert.equal(where('2027-04-20T09:20', 'p-junkai').enter.bearing, landed.bearing, 'drives in from the west');
  assert.equal(where('2027-04-20T08:50', 'p-makena').group, car.group, 'same car, one badge');
  // Ximena is late: the badge says so, and she is the only one.
  assert.deepEqual(positionsAt(data, STAGED).filter((p) => p.late).map((p) => p.personId), ['p-ximena']);
  // Once everyone is in, nobody is on the edge again.
  assert.equal(positionsAt(data, dc('2027-04-21T12:00')).some((p) => p.edge || p.enter), false);
});

test('playback range comes from the data', () => {
  const range = playbackRange(data);
  assert.equal(new Date(range.start).toISOString(), '2027-04-19T16:40:00.000Z', 'Singapore departure');
  assert.equal(range.end, dc('2027-04-23T22:00'), 'twenty minutes after the last flight home, the rebooked one');
});

test('itinerary: travel first, then events, with the home zone in words', () => {
  const plan = itineraryFor(data, 'p-sayuri', STAGED);
  assert.equal(plan.aheadWords, '13 hours ahead');
  assert.equal(plan.items[0].kind, 'travel');
  assert.equal(plan.items[0].car.label, 'Car 1');
  assert.ok(plan.items.slice(1, -1).every((x) => x.kind === 'event'));
  const last = plan.items[plan.items.length - 1];
  assert.deepEqual([last.kind, last.home, last.car.label, last.to.code], ['travel', true, 'Car 2', 'HND'], 'the trip home comes last');
  assert.equal(plan.staysOn, false);
  assert.equal(itineraryFor(data, 'p-makena', STAGED).staysOn, true);
  assert.equal(itineraryFor(data, 'p-makena', STAGED).items.filter((x) => x.kind === 'travel').length, 1);
  assert.ok(!plan.items.some((x) => x.id === 'e-d1-americas'), 'not invited');
  assert.equal(itineraryFor(data, 'p-delphine', STAGED).items.some((x) => x.id === 'e-d2-breakfast'), false, 'declined');
  assert.equal(itineraryFor(data, 'p-nobody', STAGED), null);
});

test('.ics: one VEVENT per attended event plus the travel each way, in UTC', () => {
  const { filename, text, entries } = toICS(data, 'p-junkai', dc('2027-04-20T08:00'));
  assert.equal(filename, 'jun-kai-seow-offsite.ics');
  assert.ok(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  assert.equal((text.match(/BEGIN:VEVENT/g) ?? []).length, entries.length);
  assert.equal(entries.length, 13, 'travel each way plus 11 events; the unanswered breakfast is left out');
  assert.match(text, /SUMMARY:Flight home: IAD to SIN \(Straitsline Air 27\)/);
  assert.match(text, /UID:t-junkai-home@quillmere\.example/);
  assert.ok(!entries.some((e) => e.uid.startsWith('e-d2-breakfast')));
  assert.match(text, /UID:t-junkai@quillmere\.example/);
  assert.match(text, /UID:e-d1-dinner@quillmere\.example\r\nDTSTAMP:20270420T120000Z\r\nDTSTART:20270420T233000Z\r\nDTEND:20270421T013000Z\r\nSEQUENCE:0/);
  assert.match(text, /STATUS:TENTATIVE/, 'tentative for the reception');
  assert.ok(!/TZID|BEGIN:VTIMEZONE/.test(text));
});

test('.ics: stable UID and a SEQUENCE that rises with each applied change', () => {
  const seq = (local) => toICS(data, 'p-junkai', dc(local)).entries.find((e) => e.uid.startsWith('e-d1-dinner'));
  assert.deepEqual([seq('2027-04-20T08:00').sequence, seq('2027-04-20T16:00').sequence], [0, 2]);
  assert.equal(seq('2027-04-20T16:00').start, dc('2027-04-20T20:00'));
  assert.equal(seq('2027-04-20T08:00').uid, seq('2027-04-20T16:00').uid);
  const flight = toICS(data, 'p-ximena', dc('2027-04-20T09:00')).entries[0];
  assert.deepEqual([flight.sequence, flight.end], [4, dc('2027-04-20T16:25')]);
});

test('.ics: lines are folded at 75 octets, end in CRLF, and text is escaped', () => {
  const { text } = toICS(data, 'p-isadora', STAGED);
  const lines = text.split('\r\n');
  assert.ok(lines.every((l) => Buffer.byteLength(l) <= 75), 'no line over 75 octets');
  assert.ok(!/[^\r]\n/.test(text), 'no bare line feeds');
  assert.match(text.replace(/\r\n /g, ''), /DESCRIPTION:Twenty minutes per region\\, then open discussion\./);
  assert.match(text.replace(/\r\n /g, ''), /LOCATION:Plumwright\\, Shaw/);
});

// Raw tabs for tests that need to alter the data.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.js';
const rawTabs = expandTabs(JSON.parse(readFileSync(join(ROOT, 'site', 'data', 'snapshot.json'), 'utf8')).tabs);

test('plan: travel steps and events in one list that follows the playhead', () => {
  const at = (local) => planAt(data, dc(local));
  const staged = planAt(data, STAGED);
  assert.equal(staged.length, 12 + 12 + 6 + 15 + 11 + 6, 'arriving: a takeoff and a landing each and six car runs; fifteen events; leaving: eleven departures and six car runs');
  assert.ok(staged.every((x, i) => i === 0 || staged[i - 1].start <= x.start), 'in time order');
  assert.equal(staged.find((x) => x.upNext).title, 'Delphine lands at DCA');
  assert.equal(staged.filter((x) => x.upNext).length, 1);
  assert.equal(staged.find((x) => x.id === 't-junkai:arrive').phase, 'past');
  const late = staged.find((x) => x.id === 't-ximena:arrive');
  assert.deepEqual([late.title, late.was, late.phase], ['Ximena lands at IAD', '1:30 PM', 'next']);
  assert.match(late.sub, /2 h 55 min late/);
  assert.equal(planAt(data, dc('2027-04-20T08:00')).find((x) => x.id === 't-ximena:arrive').was, null, 'the delay is not known yet');
  const car2 = at('2027-04-20T09:00').find((x) => x.kind === 'car' && x.people.includes('p-junkai'));
  assert.deepEqual([car2.phase, car2.people.length, car2.title], ['now', 3, 'Car 2 leaves IAD for The Larkmoor Hotel']);
  assert.equal(staged.find((x) => x.kind === 'car' && x.people.includes('p-theo')).title, 'Car 5 leaves Washington Union Station for Hotel Sablewood');
  // Rafael is moved to another car at 2:00 PM, so the 2:20 PM run splits in two.
  assert.equal(at('2027-04-20T14:05').filter((x) => x.kind === 'car').length, 7 + 6, 'seven arriving, six leaving');
  assert.equal(at('2027-04-21T11:00').find((x) => x.phase === 'now').title, 'Regional outlooks');
  assert.equal(at('2027-04-20T16:00').find((x) => x.id === 'e-d1-dinner').edits.length > 0, true, 'the moved dinner is marked');
  assert.deepEqual([...new Set(staged.map((x) => x.day))].length, 5, 'Monday departures, three offsite days, then Friday for the trips home');
});

test('trips home: the track runs hotel, car, airport, then gone', () => {
  const where = (local, id) => positionsAt(data, dc(local)).find((p) => p.personId === id);
  // Rafael: Larkmoor to DCA (in the frame) at 7:30 AM Friday, takes off 9:15 AM.
  assert.equal(where('2027-04-23T07:00', 'p-rafael').venueId, 'v-larkmoor');
  assert.deepEqual([where('2027-04-23T07:40', 'p-rafael').mode, where('2027-04-23T07:40', 'p-rafael').edge], ['car', false]);
  assert.equal(where('2027-04-23T08:30', 'p-rafael').venueId, 'v-dca');
  const off = where('2027-04-23T09:20', 'p-rafael');
  assert.ok(off.exit.p > 0 && off.exit.p < 1, 'flies out to the edge');
  assert.equal(where('2027-04-23T10:30', 'p-rafael').gone, true);
  assert.equal(where('2027-04-23T21:00', 'p-rafael').gone, true, 'still gone after landing at home');
  // Tanvi: Sablewood to IAD (outside the frame) at 8:30 AM, takes off 11:30 AM.
  const leaving = where('2027-04-23T08:35', 'p-tanvi');
  assert.ok(leaving.exit && leaving.mode === 'car', 'drives out towards Dulles');
  const waiting = where('2027-04-23T10:00', 'p-tanvi');
  assert.deepEqual([waiting.edge, waiting.venueId, waiting.nextMode, waiting.outbound, waiting.eta], [true, 'v-iad', 'flight', true, dc('2027-04-23T11:30')]);
  assert.equal(where('2027-04-23T11:31', 'p-tanvi').gone, true);
  // Makena stays on.
  assert.deepEqual([where('2027-04-23T21:00', 'p-makena').venueId, where('2027-04-23T21:00', 'p-makena').gone], ['v-larkmoor', false]);
  // Thursday night: Theo is at dinner, back at the hotel, then on the 9:55 PM train.
  assert.equal(where('2027-04-22T20:00', 'p-theo').venueId, 'v-fennel-yard');
  assert.equal(where('2027-04-22T21:40', 'p-theo').venueId, 'v-was');
  assert.equal(positionsAt(data, dc('2027-04-23T21:45')).filter((p) => !p.gone).length, 1, 'only the person staying on is left');
});

test('departures board: status follows the playhead; one person stays on', () => {
  const row = (local, id) => departuresBoard(data, dc(local)).rows.find((r) => r.personId === id);
  assert.equal(row('2027-04-21T12:00', 'p-junkai').status, 'scheduled');
  assert.equal(row('2027-04-23T07:10', 'p-junkai').status, 'checkedout');
  assert.equal(row('2027-04-23T07:30', 'p-junkai').status, 'enroute');
  assert.deepEqual([row('2027-04-23T09:00', 'p-junkai').status, row('2027-04-23T09:00', 'p-junkai').label], ['atport', 'At the airport']);
  assert.equal(row('2027-04-23T11:00', 'p-junkai').status, 'departed');
  assert.equal(row('2027-04-22T21:40', 'p-theo').label, 'At the station');
  assert.deepEqual([row('2027-04-23T09:00', 'p-makena').status, row('2027-04-23T09:00', 'p-makena').travel], ['staying', null]);
  assert.equal(row('2027-04-22T12:00', 'p-callum').tight, true);
  assert.equal(row('2027-04-22T12:00', 'p-dashiell').tight, false);
  const board = departuresBoard(data, dc('2027-04-22T21:15'));
  assert.deepEqual(board.groups.map((g) => [g.status, g.rows.length]), [['enroute', 4], ['scheduled', 7], ['staying', 1]]);
});

test('trips home: a cancelled flight is rebooked, its car moves, and the first car runs light', () => {
  const before = dc('2027-04-23T06:30');
  const after = dc('2027-04-23T06:55');
  const isadora = (t) => departuresBoard(data, t).rows.find((r) => r.personId === 'p-isadora');
  assert.deepEqual([isadora(before).travel.number, isadora(before).car.label, isadora(before).delayed], ['843', 'Car 1', false]);
  assert.deepEqual([isadora(after).travel.number, isadora(after).wasNumber, isadora(after).car.label, isadora(after).delayed], ['845', '843', 'Car 3', true]);
  assert.equal(isadora(after).depart, dc('2027-04-23T21:40'));
  const rebooked = exceptionsAt(data, after).find((x) => x.type === 'delayed' && x.people[0] === 'p-isadora');
  assert.match(rebooked.title, /is rebooked and leaves 10 h 30 min later/);
  const light = (t) => exceptionsAt(data, t).filter((x) => x.type === 'emptySeats' && x.phase === 'open');
  assert.equal(light(before).length, 0);
  assert.deepEqual(light(after).map((x) => [x.carId, x.people.length]), [['c-1', 2]], 'Car 1 now carries two in five seats');
  assert.equal(attendeeNotice(data, after).id, 'ch-17', 'the traveler is told about the new pickup');
  const step = planAt(data, after).find((x) => x.id === 't-isadora-home:depart');
  assert.deepEqual([step.title, step.was], ['Isadora takes off for Sao Paulo', '11:10 AM']);
  assert.match(step.sub, /Aerovia Jacaranda 845 from IAD\. Rebooked from 843\./);
  assert.equal(toICS(data, 'p-isadora', after).entries.find((e) => e.uid.startsWith('t-isadora-home')).sequence, 7);
});

test('exceptions: a tight airport run is flagged until the car leaves', () => {
  const tight = (local) => exceptionsAt(data, dc(local)).filter((x) => x.type === 'tightRun');
  const open = tight('2027-04-22T12:00');
  assert.deepEqual(open.map((x) => [x.people[0], x.phase]), [['p-callum', 'open']], 'the only one: an international flight 85 minutes after the car arrives');
  assert.match(open[0].title, /reaches DCA 1 h 25 min before departure/);
  assert.match(open[0].detail, /The margin set for international flights is 2 h\./);
  assert.equal(tight('2027-04-22T21:10')[0].phase, 'past');
});
