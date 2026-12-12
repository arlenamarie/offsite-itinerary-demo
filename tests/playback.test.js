import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline } from '../site/src/playback.js';
import { loadSnapshot, dc } from './helpers.js';

const data = await loadSnapshot();
const tl = buildTimeline(data);

test('playback: the bar runs from the first departure to the end of the last event', () => {
  assert.equal(tl.toTime(0), tl.start);
  assert.equal(tl.toTime(1), tl.end);
  assert.equal(new Date(tl.start).toISOString(), '2027-04-19T16:40:00.000Z');
  assert.ok(tl.end >= dc('2027-04-22T20:30'));
});

test('playback: time and bar position convert both ways and only move forward', () => {
  for (const local of ['2027-04-19T20:00', '2027-04-20T13:45', '2027-04-21T03:00', '2027-04-21T12:00', '2027-04-22T19:00']) {
    assert.ok(Math.abs(tl.toTime(tl.toBar(dc(local))) - dc(local)) < 1000, local);
  }
  let last = -1;
  for (let i = 0; i <= 200; i++) { const t = tl.toTime(i / 200); assert.ok(t >= last); last = t; }
});

test('playback: overnights are compressed', () => {
  const night = tl.toBar(dc('2027-04-21T06:00')) - tl.toBar(dc('2027-04-20T23:30'));
  const morning = tl.toBar(dc('2027-04-21T12:30')) - tl.toBar(dc('2027-04-21T08:30'));
  assert.ok(night < morning / 2, 'six and a half night hours take less bar than four working hours');
});
