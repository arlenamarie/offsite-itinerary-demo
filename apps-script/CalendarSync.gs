/**
 * Calendar to Sheet sync for the offsite demo (SPEC.md section 10).
 *
 * @OnlyCurrentDoc  (asks Google for access to this one Sheet only, not all of them)
 *
 * A Google Calendar is where events are added, moved and cancelled. This
 * script copies them into the Sheet, and the website keeps reading the Sheet.
 *
 * It is attached to the Sheet (Extensions, Apps Script) and run by the Google
 * account that owns the calendar. Setup steps are in apps-script/README.md.
 *
 * Rules it follows:
 *   - It finds every column by its header name, never by position, and every
 *     tab by its name. Moving columns is safe. Renaming a tab or a header that
 *     it uses is not; the script stops with a message naming what is missing.
 *   - It never deletes a row. A deleted calendar event becomes "cancelled".
 *   - A change to an event's time or place is written to the Changes tab, so
 *     the website shows "Updated". The Events row keeps the original value.
 *   - Everything it could not do is written to the "Sync log" tab.
 *
 * The first half of this file is plain logic with no Google services in it,
 * so it can be tested on a computer (tests/calendar-sync.test.js). The second
 * half is the part that talks to the Sheet and the calendar.
 */

// ---------------------------------------------------------------------------
// Part 1: plain logic
// ---------------------------------------------------------------------------

var OFFSITE_TAG = 'offsite_event_id'; // stored on each calendar event
var SEEDED_FLAG = 'offsite_calendar_seeded';
var SETTINGS_TAB = 'Sync settings';
var LOG_TAB = 'Sync log';

// key, starting value, note shown beside it in the "Sync settings" tab
var SYNC_DEFAULTS = [
  ['calendar_name', 'Quillmere Offsite', 'The calendar this script reads. It is created by "Set up" if it does not exist.'],
  ['change_moment', '', 'When on the playback timeline an edit appears, like 2027-04-20T13:45. Blank uses staged_moment from Config.'],
  ['change_author', 'Wren Halloway', 'The name shown beside synced changes in the change log.'],
  ['new_event_attendance', 'everyone', 'Who is put on a new event: everyone or nobody.'],
  ['new_event_response', 'accepted', 'Their reply on a new event: accepted, tentative or needsAction.'],
  ['max_km_from_centre', '15', 'A looked-up address further than this from the venues is refused.'],
];

var EVENT_VENUE_TYPES = ['hotel', 'office', 'restaurant', 'reception'];

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

// "2027-04-20T19:30" plus a number of minutes, as the same kind of text.
function addMinutes(local, minutes) {
  var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) return local;
  var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) + minutes * 60000);
  return d.getUTCFullYear() + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate()) + 'T' + pad2_(d.getUTCHours()) + ':' + pad2_(d.getUTCMinutes());
}

// "2027-04-20T19:30" -> "7:30 PM"
function clockWords(local) {
  var m = /T(\d{2}):(\d{2})/.exec(local);
  if (!m) return local;
  var h = +m[1];
  return ((h + 11) % 12 + 1) + ':' + m[2] + (h < 12 ? ' AM' : ' PM');
}

// "2027-04-21T19:30" -> "Wednesday 21 April"
function dayWords(local) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(local);
  if (!m) return local;
  var days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return days[d.getUTCDay()] + ' ' + (+m[3]) + ' ' + months[+m[2] - 1];
}

// Calendar descriptions can carry formatting. Keep the words only.
function plainText(html) {
  return String(html == null ? '' : html)
    .replace(/<br\s*\/?>(\s*)/gi, ' ').replace(/<\/(p|div|li)>/gi, ' ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

function slugOf(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/g, '') || 'item';
}

function uniqueId_(base, taken) {
  var id = base;
  for (var n = 2; taken[id]; n++) id = base + '-' + n;
  taken[id] = true;
  return id;
}

// A venue name reduced to what matters for matching: "The Larkmoor Hotel" -> "larkmoor".
function nameKey(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
    .filter(function (w) { return w && w !== 'the' && w !== 'hotel'; }).join(' ');
}

function editDistance(a, b) {
  var prev = [];
  for (var j = 0; j <= b.length; j++) prev[j] = j;
  for (var i = 1; i <= a.length; i++) {
    var row = [i];
    for (var k = 1; k <= b.length; k++) {
      row[k] = Math.min(prev[k] + 1, row[k - 1] + 1, prev[k - 1] + (a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

// A forgiving match of a calendar location against the Venues tab.
// Returns a venue_id, or null when nothing is close enough.
function matchVenue(location, venues) {
  var whole = nameKey(location);
  var first = nameKey(String(location).split(',')[0]);
  if (!whole) return null;
  var list = venues.filter(function (v) { return v.type !== 'origin'; });
  var i;
  for (i = 0; i < list.length; i++) {
    var key = nameKey(list[i].name);
    if (key && (key === first || key === whole)) return list[i].venue_id;
  }
  for (i = 0; i < list.length; i++) {
    var k2 = nameKey(list[i].name);
    if (k2.length >= 5 && (' ' + whole + ' ').indexOf(' ' + k2 + ' ') >= 0) return list[i].venue_id;
  }
  // A typo or two, but only when exactly one venue is that close.
  var near = list.filter(function (v) {
    var k3 = nameKey(v.name);
    return k3.length >= 6 && editDistance(k3, first) <= 2;
  });
  return near.length === 1 ? near[0].venue_id : null;
}

function distanceKm(a, b) {
  var rad = Math.PI / 180;
  var dLat = (b.lat - a.lat) * rad;
  var dLng = (b.lng - a.lng) * rad;
  var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

// The middle of the places where events are held.
function venueCentre(venues) {
  var used = venues.filter(function (v) { return EVENT_VENUE_TYPES.indexOf(v.type) >= 0 && !isNaN(parseFloat(v.lat)) && !isNaN(parseFloat(v.lng)); });
  if (!used.length) return null;
  var lat = 0;
  var lng = 0;
  used.forEach(function (v) { lat += parseFloat(v.lat); lng += parseFloat(v.lng); });
  return { lat: lat / used.length, lng: lng / used.length };
}

function guessType(title) {
  if (/breakfast/i.test(title)) return 'breakfast';
  if (/dinner|supper/i.test(title)) return 'dinner';
  if (/reception|drinks|cocktail/i.test(title)) return 'reception';
  return 'session';
}

// Each event as it stands once every row in Changes has been applied.
// Returns { id: { ...event row, base_status, lastAt, changed: {field: true} } }.
function effectiveEvents(events, changes) {
  var out = {};
  events.forEach(function (e) {
    if (!e.event_id) return;
    var copy = {};
    Object.keys(e).forEach(function (k) { copy[k] = e[k]; });
    copy.base_status = e.status;
    copy.lastAt = '';
    copy.changed = {};
    out[e.event_id] = copy;
  });
  changes.map(function (c, order) { return { c: c, order: order }; })
    .filter(function (x) { return x.c.entity === 'event' && out[x.c.entity_id] && x.c.field; })
    .sort(function (a, b) { return a.c.at < b.c.at ? -1 : a.c.at > b.c.at ? 1 : a.order - b.order; })
    .forEach(function (x) {
      var e = out[x.c.entity_id];
      e[x.c.field] = x.c.new_value;
      e.changed[x.c.field] = true;
      if (x.c.at > e.lastAt) e.lastAt = x.c.at;
    });
  return out;
}

function venueById_(venues, id) {
  for (var i = 0; i < venues.length; i++) if (venues[i].venue_id === id) return venues[i];
  return null;
}

// What the calendar should hold to start with: one entry per live event.
function seedPayloads(input) {
  var eff = effectiveEvents(input.events, input.changes);
  return Object.keys(eff).filter(function (id) { return eff[id].status !== 'cancelled'; }).map(function (id) {
    var e = eff[id];
    var v = venueById_(input.venues, e.venue_id);
    return {
      event_id: id, title: e.title, description: e.description || '', start: e.start, end: e.end,
      location: v ? v.name + (v.neighborhood ? ', ' + v.neighborhood : '') : '',
    };
  });
}

/**
 * Compares the calendar with the Sheet and says what to write. Changes nothing itself.
 *
 * input:  { config, settings, events, changes, venues, people, calendarEvents }
 *         Sheet rows are objects keyed by header name. Calendar events are
 *         { calId, tagId, title, description, location, start, end, allDay }
 *         with start and end as "2027-04-20T19:30" in the event time zone.
 * deps:   { geocode(address, centre) } returning { lat, lng, neighborhood } or null. Optional.
 * output: { refused, newEvents, eventEdits, newChanges, newVenues, newAttendance, tags, log }
 */
function planSync(input, deps) {
  var config = input.config;
  var settings = input.settings || {};
  var out = { refused: false, newEvents: [], eventEdits: [], newChanges: [], newVenues: [], newAttendance: [], tags: [], log: [] };
  var say = function (level, message) { out.log.push({ level: level, message: message }); };

  var eff = effectiveEvents(input.events, input.changes);
  var venues = input.venues.slice();
  var centre = venueCentre(venues);
  var maxKm = parseFloat(settings.max_km_from_centre) || 15;
  var windowStart = config.start_date + 'T00:00';
  var windowEnd = addMinutes(config.end_date + 'T00:00', 2 * 24 * 60); // through the day people travel home
  var stamp = settings.change_moment || config.staged_moment;
  var author = settings.change_author || 'Calendar sync';

  var takenEvents = {};
  Object.keys(eff).forEach(function (id) { takenEvents[id] = true; });
  var takenVenues = {};
  venues.forEach(function (v) { takenVenues[v.venue_id] = true; });
  var changeNumber = 0;
  input.changes.forEach(function (c) {
    var m = /^ch-(\d+)$/.exec(c.change_id || '');
    if (m && +m[1] > changeNumber) changeNumber = +m[1];
  });

  // Safety: an empty or wrong calendar must not cancel the whole offsite.
  var live = Object.keys(eff).filter(function (id) { return eff[id].status !== 'cancelled'; });
  var known = input.calendarEvents.filter(function (c) { return c.tagId && eff[c.tagId]; });
  if (live.length && !known.length) {
    out.refused = true;
    say('error', 'Nothing was changed: the calendar holds none of the ' + live.length + ' events in the Sheet. Check calendar_name in "' + SETTINGS_TAB + '", or run "Set up" again.');
    return out;
  }

  var inWindow = function (start, end) { return start < end && start >= windowStart && end <= windowEnd; };

  // One timeline moment per event per sync, after any change already on that event.
  var momentFor = function (e) {
    if (!e.syncAt) e.syncAt = e.lastAt && e.lastAt >= stamp ? addMinutes(e.lastAt, 1) : stamp;
    return e.syncAt;
  };
  var addChange = function (e, field, oldValue, newValue, message, audience) {
    changeNumber++;
    out.newChanges.push({
      change_id: 'ch-' + pad2_(changeNumber), at: momentFor(e), author: author, entity: 'event', entity_id: e.event_id,
      field: field, old_value: oldValue, new_value: newValue, message: message, audience: audience,
    });
    e[field] = newValue;
  };

  // A location as a venue_id, adding a Venues row from a map lookup when it is new.
  var resolveVenue = function (location, title, type) {
    if (!String(location || '').trim()) return { id: null, why: 'it has no location' };
    var id = matchVenue(location, venues);
    if (id) return { id: id };
    var found = deps && deps.geocode && centre ? deps.geocode(location, centre) : null;
    if (!found) return { id: null, why: 'the location "' + location + '" is not in the Venues tab and a map lookup found nothing' };
    var km = distanceKm(centre, found);
    if (km > maxKm) return { id: null, why: 'the location "' + location + '" was found ' + Math.round(km) + ' km from the other venues, which is past the ' + maxKm + ' km limit' };
    var name = String(location).split(',')[0].trim();
    var hotel = venues.filter(function (v) { return v.type === 'hotel'; })[0];
    var row = {
      venue_id: uniqueId_('v-' + slugOf(name), takenVenues), name: name,
      type: type === 'reception' ? 'reception' : type === 'session' ? 'office' : 'restaurant',
      code: '', neighborhood: found.neighborhood || '', city: hotel ? hotel.city : '',
      lat: String(Math.round(found.lat * 10000) / 10000), lng: String(Math.round(found.lng * 10000) / 10000),
      time_zone: config.event_tz,
    };
    venues.push(row);
    out.newVenues.push(row);
    say('warn', 'Added the venue "' + name + '" from a map lookup of "' + location + '" for "' + title + '". Please check its pin and its type (' + row.type + ') in the Venues tab.');
    return { id: row.venue_id };
  };

  var seen = {};
  var repeats = {};
  input.calendarEvents.forEach(function (c) {
    if (repeats[c.calId]) {
      if (repeats[c.calId] === 1) say('held', '"' + c.title + '" repeats in the calendar. Only its first date is used.');
      repeats[c.calId]++;
      return;
    }
    repeats[c.calId] = 1;
    var title = String(c.title || '').trim();
    var description = plainText(c.description);
    var isKnown = c.tagId && eff[c.tagId] && !seen[c.tagId];

    if (isKnown) {
      var e = eff[c.tagId];
      seen[c.tagId] = true;
      if (title && title !== e.title) {
        if (e.changed.title) say('held', 'The new title "' + title + '" was not copied, because the Changes tab already changes the title of ' + e.event_id + '.');
        else { out.eventEdits.push({ event_id: e.event_id, field: 'title', value: title }); e.title = title; }
      }
      if (description !== plainText(e.description)) {
        if (e.changed.description) say('held', 'The new description of "' + e.title + '" was not copied, because the Changes tab already changes it.');
        else { out.eventEdits.push({ event_id: e.event_id, field: 'description', value: description }); e.description = description; }
      }
      if (e.status === 'cancelled') {
        addChange(e, 'status', 'cancelled', e.base_status && e.base_status !== 'cancelled' ? e.base_status : 'confirmed', e.title + ' is back on.', 'both');
      }
      if (c.allDay) { say('held', '"' + e.title + '" is an all-day event in the calendar. Its time was left as it was.'); return; }
      var place = resolveVenue(c.location, e.title, e.type);
      if (!place.id) say('held', 'The place of "' + e.title + '" was left as it was, because ' + place.why + '.');
      else if (place.id !== e.venue_id) {
        var v = venueById_(venues, place.id);
        addChange(e, 'venue_id', e.venue_id, place.id, e.title + ' moves to ' + v.name + (v.neighborhood ? ', ' + v.neighborhood : '') + '.', 'both');
      }
      if (c.start !== e.start || c.end !== e.end) {
        if (!inWindow(c.start, c.end)) {
          say('held', 'The new time of "' + e.title + '" (' + dayWords(c.start) + ', ' + clockWords(c.start) + ') was not copied, because it falls outside the offsite dates.');
        } else {
          var oldStart = e.start;
          var oldEnd = e.end;
          if (c.start !== oldStart) {
            var when = (c.start.slice(0, 10) !== oldStart.slice(0, 10) ? dayWords(c.start) + ', ' : '') + clockWords(c.start);
            addChange(e, 'start', oldStart, c.start, e.title + ' moved to ' + when + '. It was ' + clockWords(oldStart) + '.', 'both');
          }
          if (c.end !== oldEnd) {
            addChange(e, 'end', oldEnd, c.end, e.title + ' now ends at ' + clockWords(c.end) + '.', c.start !== oldStart ? 'host' : 'both');
          }
        }
      }
      return;
    }

    // A calendar event the Sheet has not seen before.
    if (!title) { say('held', 'A calendar event with no title on ' + dayWords(c.start) + ' was not copied.'); return; }
    if (c.allDay) { say('held', '"' + title + '" was not copied, because it is an all-day event.'); return; }
    if (!inWindow(c.start, c.end)) { say('held', '"' + title + '" (' + dayWords(c.start) + ') was not copied, because it falls outside the offsite dates.'); return; }
    var type = guessType(title);
    var where = resolveVenue(c.location, title, type);
    if (!where.id) { say('held', '"' + title + '" was not copied, because ' + where.why + '.'); return; }
    var id = uniqueId_('e-cal-' + slugOf(title), takenEvents);
    var meal = /breakfast|lunch|dinner|supper/i.test(title);
    var row = {
      event_id: id, title: title, description: description, start: c.start, end: c.end, time_zone: '',
      venue_id: where.id, status: 'confirmed', type: type, is_meal: meal ? 'yes' : '', dietary_supported: '',
    };
    out.newEvents.push(row);
    out.tags.push({ calId: c.calId, eventId: id });
    seen[id] = true;
    eff[id] = row;
    var invited = 0;
    if ((settings.new_event_attendance || 'everyone') === 'everyone') {
      (input.people || []).forEach(function (p) {
        if (!p.person_id) return;
        out.newAttendance.push({ event_id: id, person_id: p.person_id, response: settings.new_event_response || 'accepted', role: 'attendee' });
        invited++;
      });
    }
    say('info', 'Added "' + title + '" on ' + dayWords(c.start) + ' at ' + clockWords(c.start) + ' as a ' + type + ', with ' + invited + ' people on it.'
      + (meal ? ' It is a meal with no dietary options listed, so the host view will flag it until dietary_supported is filled in.' : ''));
  });

  // Events that are in the Sheet but no longer in the calendar.
  Object.keys(eff).forEach(function (id) {
    var e = eff[id];
    if (seen[id] || e.status === 'cancelled') return;
    addChange(e, 'status', e.status, 'cancelled', e.title + ' is cancelled.', 'both');
  });

  out.newChanges.forEach(function (c) { say('info', 'Change written: ' + c.message); });
  out.eventEdits.forEach(function (x) { say('info', 'Updated the ' + x.field + ' of ' + x.event_id + '.'); });
  return out;
}

// For the tests. Apps Script has no "module", so this line does nothing there.
if (typeof module !== 'undefined') {
  module.exports = {
    addMinutes: addMinutes, clockWords: clockWords, dayWords: dayWords, plainText: plainText, slugOf: slugOf, nameKey: nameKey,
    editDistance: editDistance, matchVenue: matchVenue, distanceKm: distanceKm, guessType: guessType,
    effectiveEvents: effectiveEvents, seedPayloads: seedPayloads, planSync: planSync, SYNC_DEFAULTS: SYNC_DEFAULTS,
  };
}

// ---------------------------------------------------------------------------
// Part 2: the Sheet and the calendar
// ---------------------------------------------------------------------------

// Adds the "Offsite sync" menu each time the Sheet is opened.
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Offsite sync')
    .addItem('1. Set up (creates the calendar and fills it)', 'setUpOffsiteCalendar')
    .addItem('2. Sync now', 'syncCalendarToSheet')
    .addItem('3. Turn on automatic sync', 'turnOnAutomaticSync')
    .addSeparator()
    .addItem('Turn off automatic sync', 'turnOffAutomaticSync')
    .addToUi();
}

// Reads a tab into objects keyed by header name. Blank rows are skipped.
function readTabByHeaders_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('The tab "' + name + '" was not found. Was it renamed?');
  var values = sheet.getDataRange().getDisplayValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    if (values[r].join('').trim() === '') continue;
    var row = { _row: r + 1 };
    headers.forEach(function (h, i) { if (h) row[h] = String(values[r][i]).trim(); });
    rows.push(row);
  }
  return { sheet: sheet, headers: headers, rows: rows };
}

function requireHeaders_(tab, name, needed) {
  needed.forEach(function (h) {
    if (tab.headers.indexOf(h) < 0) throw new Error('The tab "' + name + '" has no column called "' + h + '".');
  });
}

// Appends rows as plain text, so "2027-04-20T19:30" is not turned into a date.
function appendRowsByHeaders_(tab, rows) {
  if (!rows.length) return;
  var values = rows.map(function (row) {
    return tab.headers.map(function (h) { return row[h] == null ? '' : String(row[h]); });
  });
  var first = tab.sheet.getLastRow() + 1;
  var spare = tab.sheet.getMaxRows() - first + 1;
  if (spare < values.length) tab.sheet.insertRowsAfter(tab.sheet.getMaxRows(), values.length - spare);
  tab.sheet.getRange(first, 1, values.length, tab.headers.length).setNumberFormat('@').setValues(values);
}

// Writes one cell, found by the row's id and the column's header.
function setCellByHeaders_(tab, idHeader, id, field, value) {
  var column = tab.headers.indexOf(field) + 1;
  for (var i = 0; i < tab.rows.length; i++) {
    if (tab.rows[i][idHeader] === id && column > 0) {
      tab.sheet.getRange(tab.rows[i]._row, column).setNumberFormat('@').setValue(value);
      return;
    }
  }
}

function keyValues_(tab) {
  var out = {};
  tab.rows.forEach(function (r) { if (r.key) out[r.key] = r.value; });
  return out;
}

// Makes a small tab with a header row in the Sheet's own header style.
function ensureTab_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (sheet) return sheet;
  sheet = ss.insertSheet(name, ss.getNumSheets());
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  var model = ss.getSheetByName('Events');
  if (model) model.getRange(1, 1).copyTo(sheet.getRange(1, 1, 1, headers.length), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  sheet.setFrozenRows(1);
  if (sheet.getMaxColumns() > headers.length) sheet.deleteColumns(headers.length + 1, sheet.getMaxColumns() - headers.length);
  return sheet;
}

// Reads the settings tab, creating it and adding any missing setting.
function readSyncSettings_(ss) {
  ensureTab_(ss, SETTINGS_TAB, ['key', 'value', 'note']);
  var tab = readTabByHeaders_(ss, SETTINGS_TAB);
  var have = keyValues_(tab);
  var missing = SYNC_DEFAULTS.filter(function (d) { return !(d[0] in have); });
  appendRowsByHeaders_(tab, missing.map(function (d) { return { key: d[0], value: d[1], note: d[2] }; }));
  missing.forEach(function (d) { have[d[0]] = d[1]; });
  return have;
}

// Adds lines to the "Sync log" tab. A "held" line is not repeated while the
// same message is among the last 200 lines, so a 5 minute timer does not fill the tab.
function appendSyncLog_(ss, entries) {
  if (!entries.length) return;
  ensureTab_(ss, LOG_TAB, ['when', 'level', 'message']);
  var tab = readTabByHeaders_(ss, LOG_TAB);
  var recent = {};
  tab.rows.slice(-200).forEach(function (r) { recent[r.message] = true; });
  var now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  appendRowsByHeaders_(tab, entries.filter(function (x) { return !(x.level === 'held' && recent[x.message]); })
    .map(function (x) { return { when: now, level: x.level, message: x.message }; }));
}

// Loads the tabs the sync needs and checks the columns it relies on.
function loadSheetForSync_(ss) {
  var tabs = {
    Events: readTabByHeaders_(ss, 'Events'), Changes: readTabByHeaders_(ss, 'Changes'), Venues: readTabByHeaders_(ss, 'Venues'),
    People: readTabByHeaders_(ss, 'People'), Attendance: readTabByHeaders_(ss, 'Attendance'), Config: readTabByHeaders_(ss, 'Config'),
  };
  requireHeaders_(tabs.Events, 'Events', ['event_id', 'title', 'description', 'start', 'end', 'venue_id', 'status', 'type']);
  requireHeaders_(tabs.Changes, 'Changes', ['change_id', 'at', 'author', 'entity', 'entity_id', 'field', 'old_value', 'new_value', 'message', 'audience']);
  requireHeaders_(tabs.Venues, 'Venues', ['venue_id', 'name', 'type', 'neighborhood', 'city', 'lat', 'lng', 'time_zone']);
  requireHeaders_(tabs.People, 'People', ['person_id']);
  requireHeaders_(tabs.Attendance, 'Attendance', ['event_id', 'person_id', 'response', 'role']);
  requireHeaders_(tabs.Config, 'Config', ['key', 'value']);
  var config = keyValues_(tabs.Config);
  ['event_tz', 'start_date', 'end_date', 'staged_moment'].forEach(function (k) {
    if (!config[k]) throw new Error('Config has no value for "' + k + '".');
  });
  return { tabs: tabs, config: config };
}

function localToDate_(local, timeZone) { return Utilities.parseDate(local, timeZone, "yyyy-MM-dd'T'HH:mm"); }
function dateToLocal_(date, timeZone) { return Utilities.formatDate(date, timeZone, "yyyy-MM-dd'T'HH:mm"); }

// The offsite calendar, found by name among the calendars this account owns.
function findOffsiteCalendar_(settings, config, createIfMissing) {
  var found = CalendarApp.getOwnedCalendarsByName(settings.calendar_name);
  if (found.length) return found[0];
  if (!createIfMissing) throw new Error('No calendar called "' + settings.calendar_name + '" is owned by this account. Run "Set up" first.');
  return CalendarApp.createCalendar(settings.calendar_name, { timeZone: config.event_tz });
}

// Every calendar event from a month before the offsite to a month after.
function readCalendarEvents_(calendar, config) {
  var from = new Date(localToDate_(config.start_date + 'T00:00', config.event_tz).getTime() - 30 * 86400000);
  var to = new Date(localToDate_(config.end_date + 'T00:00', config.event_tz).getTime() + 31 * 86400000);
  var events = calendar.getEvents(from, to);
  return {
    raw: events,
    plain: events.map(function (ev) {
      return {
        calId: ev.getId(), tagId: ev.getTag(OFFSITE_TAG) || '', title: ev.getTitle(), description: ev.getDescription(), location: ev.getLocation(),
        allDay: ev.isAllDayEvent(),
        start: ev.isAllDayEvent() ? dateToLocal_(ev.getAllDayStartDate(), config.event_tz) : dateToLocal_(ev.getStartTime(), config.event_tz),
        end: ev.isAllDayEvent() ? dateToLocal_(ev.getAllDayEndDate(), config.event_tz) : dateToLocal_(ev.getEndTime(), config.event_tz),
      };
    }),
  };
}

// Looks an address up with the map service built into Apps Script (no key needed).
function geocodeNearVenues_(address, centre) {
  try {
    var response = Maps.newGeocoder().setBounds(centre.lat - 0.3, centre.lng - 0.3, centre.lat + 0.3, centre.lng + 0.3).geocode(address);
    if (response.status !== 'OK' || !response.results.length) return null;
    var best = response.results[0];
    var area = '';
    best.address_components.forEach(function (part) { if (part.types.indexOf('neighborhood') >= 0) area = part.long_name; });
    return { lat: best.geometry.location.lat, lng: best.geometry.location.lng, neighborhood: area };
  } catch (err) {
    return null;
  }
}

function toast_(ss, message) {
  try { ss.toast(message, 'Offsite sync', 8); } catch (err) { /* no screen when a timer runs this */ }
}

/**
 * Menu item 1. Creates the calendar if needed and copies the Sheet's events
 * into it once. Safe to run again: events already in the calendar are skipped.
 */
function setUpOffsiteCalendar() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var settings = readSyncSettings_(ss);
  var loaded = loadSheetForSync_(ss);
  var calendar = findOffsiteCalendar_(settings, loaded.config, true);
  var already = {};
  readCalendarEvents_(calendar, loaded.config).plain.forEach(function (c) { if (c.tagId) already[c.tagId] = true; });
  var made = 0;
  seedPayloads({ events: loaded.tabs.Events.rows, changes: loaded.tabs.Changes.rows, venues: loaded.tabs.Venues.rows }).forEach(function (p) {
    if (already[p.event_id]) return;
    var ev = calendar.createEvent(p.title, localToDate_(p.start, loaded.config.event_tz), localToDate_(p.end, loaded.config.event_tz), { description: p.description, location: p.location });
    ev.setTag(OFFSITE_TAG, p.event_id);
    made++;
    Utilities.sleep(250); // stay well inside the calendar's rate limit
  });
  PropertiesService.getDocumentProperties().setProperty(SEEDED_FLAG, 'yes');
  appendSyncLog_(ss, [{ level: 'info', message: 'Set up: the calendar "' + settings.calendar_name + '" now holds the Sheet\'s events (' + made + ' added this time).' }]);
  toast_(ss, 'Set up finished. ' + made + ' events were added to the calendar "' + settings.calendar_name + '".');
}

/**
 * Menu item 2, and what the timer runs. Copies calendar changes into the Sheet.
 */
function syncCalendarToSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(20000)) return; // another sync is running
  try {
    if (PropertiesService.getDocumentProperties().getProperty(SEEDED_FLAG) !== 'yes') {
      toast_(ss, 'Run "1. Set up" first. Nothing was changed.');
      return;
    }
    var settings = readSyncSettings_(ss);
    var loaded = loadSheetForSync_(ss);
    var tabs = loaded.tabs;
    var calendar = findOffsiteCalendar_(settings, loaded.config, false);
    var read = readCalendarEvents_(calendar, loaded.config);
    var plan = planSync({
      config: loaded.config, settings: settings, events: tabs.Events.rows, changes: tabs.Changes.rows,
      venues: tabs.Venues.rows, people: tabs.People.rows, calendarEvents: read.plain,
    }, { geocode: geocodeNearVenues_ });

    if (!plan.refused) {
      // Venues first, so an event never points at a venue that is not there yet.
      appendRowsByHeaders_(tabs.Venues, plan.newVenues);
      appendRowsByHeaders_(tabs.Events, plan.newEvents);
      appendRowsByHeaders_(tabs.Attendance, plan.newAttendance);
      appendRowsByHeaders_(tabs.Changes, plan.newChanges);
      plan.eventEdits.forEach(function (x) { setCellByHeaders_(tabs.Events, 'event_id', x.event_id, x.field, x.value); });
      plan.tags.forEach(function (t) {
        read.raw.forEach(function (ev) { if (ev.getId() === t.calId) ev.setTag(OFFSITE_TAG, t.eventId); });
      });
    }
    appendSyncLog_(ss, plan.log);
    var wrote = plan.newEvents.length + plan.newChanges.length + plan.eventEdits.length;
    toast_(ss, plan.refused ? 'Nothing was changed. See the "' + LOG_TAB + '" tab.' : wrote ? wrote + ' update(s) written. See the "' + LOG_TAB + '" tab.' : 'The Sheet already matches the calendar.');
  } catch (err) {
    appendSyncLog_(ss, [{ level: 'error', message: 'The sync stopped: ' + err.message }]);
    toast_(ss, 'The sync stopped: ' + err.message);
  } finally {
    lock.releaseLock();
  }
}

function removeSyncTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncCalendarToSheet') ScriptApp.deleteTrigger(t);
  });
}

/**
 * Menu item 3. Runs the sync every 5 minutes, and also straight away when the
 * calendar changes if Google allows that kind of trigger on this calendar.
 */
function turnOnAutomaticSync() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var settings = readSyncSettings_(ss);
  var loaded = loadSheetForSync_(ss);
  var calendar = findOffsiteCalendar_(settings, loaded.config, false);
  removeSyncTriggers_();
  ScriptApp.newTrigger('syncCalendarToSheet').timeBased().everyMinutes(5).create();
  var instant = true;
  try {
    ScriptApp.newTrigger('syncCalendarToSheet').forUserCalendar(calendar.getId()).onEventUpdated().create();
  } catch (err) {
    instant = false;
  }
  appendSyncLog_(ss, [{ level: 'info', message: 'Automatic sync is on: every 5 minutes' + (instant ? ', and when the calendar changes.' : '. (A trigger on calendar changes was not accepted, so the timer is the only one.)') }]);
  toast_(ss, 'Automatic sync is on.');
}

function turnOffAutomaticSync() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  removeSyncTriggers_();
  appendSyncLog_(ss, [{ level: 'info', message: 'Automatic sync is off.' }]);
  toast_(ss, 'Automatic sync is off.');
}
