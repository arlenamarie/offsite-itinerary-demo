# Offsite itinerary demo: design spec

What the demo does, how its data is shaped, and the rules it keeps. Setup is in the README.

## 1. Goals

An itinerary app for a multi-day executive offsite, shown with invented data: what each attendee sees, and what the host needs in order to run the event.

It must:
- Look professional and load fast on a phone (390 px wide first).
- Be safe to share publicly. Everything in it is fictional.
- Make the host view the strongest screen, since that is the operations story.
- Keep the data layer swappable, so another source can replace the Sheet by replacing one module.

Out of scope: chat, photo sharing, logins, writing back to the Sheet from the site, live flight data, device location.

## 2. Design principles

- One time value drives everything. Play, the scrubber and tapping a step all call one `render(t)`.
- Positions are worked out, never tracked. Each person's place at any moment comes from their travel and the events they attend.
- The base data holds the original plan. Every edit is a row in Changes, applied in time order, so the page can show what changed and when.
- The plan follows the playhead: the current step is outlined, past steps fade and the day tab switches.
- Markers merge when people are in the same place.
- Built phone first: markers move with `translate3d`, the DOM is touched only when a value changes, and labels do not wrap.

## 3. Key decisions

| Topic | Decision |
|---|---|
| Map | One real map throughout (Leaflet), fixed on the destination city from start to finish. Travelers wait at the map edge and come in from the direction they travel from |
| Opening | Arrival opening auto-plays, then the demo parks at a staged moment on arrival day. Play and scrubber stay available. No real-clock Live mode |
| Changes | Scripted in the Sheet's Changes tab and revealed as the playhead passes each timestamp. The site is read-only |
| Data model | Eight tabs: People, Events, Attendance, Venues, Travel, Cars, Changes, Config |
| Timeline | Arrivals, the offsite days and the trips home. Playback runs from the first departure to the last trip home |
| Common Ground | A small, low-key icebreaker tab built from data the Sheet already holds |

## 4. Attendee view

### 4.1 Map and playback
- Opens on the destination city and stays there. The frame holds the hotels, the office, the restaurants and the arrival points that are close enough to fit (DCA and Union Station). The camera does not move during playback.
- The edge queue: anyone who has not reached the frame yet waits as a badge on the map edge, placed at the true compass bearing of where they are coming from (their home airport or station while travelling, the arrival airport once landed at one outside the frame, such as IAD or BWI). Each badge carries the avatar, an icon for the mode of travel (plane, train or car) and the time of the next milestone (landing, or reaching the hotel).
- Coming in: during the last minutes of a leg the badge leaves the edge and travels in a straight line to its arrival point or hotel, timed from the scheduled (or changed) times in the data. The plane icon is turned to its heading; cars and trains stay upright. Paths on the map are schematic, not real routes. This is stated once in the page footer.
- Which arrival points fit the frame is worked out from the venue coordinates, not hard-coded.
- After arrival, each person's marker moves between venues according to the events they attend.
- Position is derived only from the schedule. The page never calls the browser's geolocation API.
- Controls: Play/Pause, scrubber, speed. Playback compresses dead time (overnights) so the full offsite plays in about 50 seconds.
- On load: auto-play the arrival opening, then park at `staged_moment` from Config. With "reduce motion" set on the device, skip the animation and show the staged moment directly.

### 4.1a Plan
- The first tab. One running list per day of every step: each takeoff, each landing, each car run, then each event. Each step is labelled with what happens, its time in Washington, who is involved, and an icon for the kind of step.
- It plays with the timeline: steps fade once they have happened, the step in progress is marked "Now", the next one is marked "Next", the day tab follows the playhead, and while playback runs the list keeps the current step just under the map.
- Tapping a step moves the playhead to it. Changed steps show an "Updated" chip with the old time struck through.

### 4.2 Itinerary
- Day tabs across the offsite days. Events sorted by time: office sessions, breakfasts, dinners, a reception.
- Each event card shows time, title, venue and neighborhood, type, and a row of attendee avatars.
- Tapping an event moves the playhead to its start and focuses the map on its venue.
- An event that has been changed shows an "Updated" chip with the old value struck through.

### 4.3 Person card (tap an avatar)
- Name, title, firm role, home city.
- Home time zone in plain words relative to DC ("13 hours ahead", "same time").
- An "ask me about" line.
- That person's own itinerary: their travel plus the events they are attending.
- "Add to calendar" button (section 4.5).

### 4.4 Time display
- Every time shows DC local time. Inside a person card, each time also shows that person's home time ("8:00 AM in DC, 9:00 PM at home").
- Offsets are computed with the browser's `Intl` time zone support from IANA zone names in the data, so daylight saving is handled for the actual dates. No fixed offsets in code.

### 4.5 Add to calendar (.ics)
- Built in the browser, no server. One file per person: `firstname-lastname-offsite.ics`.
- One VEVENT per event the person is attending (accepted or tentative), plus their travel each way.
- Times are written in UTC, so no time zone block is needed.
- Stable UID per event (`<event_id>@<demo domain>`), SEQUENCE raised by one per applied change, so re-importing updates rather than duplicates.
- Reflects the plan as of the current playhead.

### 4.6 Change banner
- When the playhead passes a Changes row whose audience includes attendees, a banner shows its message ("Dinner moved to 8:00"). Dismissible. Scrubbing back before the change removes it.

### 4.7 Common Ground tab
- Six prompts of the form "Who would you ask about ...?", built from the "ask me about" lines, so there is nothing extra to maintain.
- Tapping a prompt lets the viewer pick a person; a correct pick counts as a connection.
- The only score is a count of connections made, stored in that viewer's browser.
- Low key in tone. No leaderboard.

## 5. Host view (the most important screen)

Reached by a simple toggle in the header, also linkable as `#host`. This is a view switch, not security, and the page says nothing that suggests otherwise.

### 5.1 Arrivals board
One row per traveler, grouped by status, with ETA, arrival point, and assigned car. Status comes from the playhead time `t`:

| Status | Rule |
|---|---|
| Scheduled | `t` is before departure |
| In the air (or "On the train") | departure <= `t` < arrival |
| Landed (or "Arrived") | arrival <= `t` < `car_depart` |
| En route | `car_depart` <= `t` < `checked_in` |
| Checked in | `t` >= `checked_in` |

Departure and arrival use the estimated time when a change has set one, otherwise the scheduled time. A delayed row shows both.

### 5.1a Departures board
The same idea for the trips home: one row per traveler, grouped by status (at the hotel, checked out, on the way, at the airport or station, departed). Someone with no trip home is listed as staying on. A rebooked trip shows the old and new times and numbers.

### 5.2 Exceptions list
Computed by the data model at time `t`, most urgent first. Each exception names the people and the event or car involved.

| Exception | Rule |
|---|---|
| Delayed arrival | `est_arrive` minus `sched_arrive` >= `delay_threshold_min`. Escalated if the new arrival would miss the person's first accepted event |
| Unconfirmed attendee | Person `rsvp_status` is not `confirmed`, or an Attendance `response` is `needsAction` for an event starting within `unconfirmed_window_hours` |
| Car over capacity | Riders on a run exceed the car's `capacity`. A run is one `car_id` plus one `car_depart` time |
| Car with empty seats | A run has at least `car_empty_seats_flag` empty seats |
| Dietary conflict | A person with a `dietary` value has accepted a meal event whose `dietary_supported` list does not include it |
| Long time zone shift | Home zone differs from the event zone by >= `tz_shift_threshold_hours`, and the person's first session after arriving starts before `early_session_before` and within 24 hours of arrival |
| Delayed departure | On a trip home, `est_depart` minus `sched_depart` >= `delay_threshold_min` |
| Tight airport run | On a trip home, the car reaches the airport or station less than a set margin before departure. The margin is a Config value, one each for international flights, domestic flights and trains |

### 5.3 Change log
Every Changes row with a timestamp at or before `t`, newest first: when, who made it, what changed (old value to new value), and the message attendees saw.

## 6. Data model

Backend is one Google Sheet, read as published CSV, one tab per table. Each tab is pinned by its `gid`. Headers are matched by name, so columns can be reordered. Coordinates are stored in the Sheet; nothing is geocoded at load time.

Conventions:
- Ids are short lowercase strings (`p-amara`, `e-day1-dinner`, `v-dca`). Rows can be reordered freely.
- Date-times are local wall time in ISO form, `2027-03-09T19:30`, read in the time zone of the row's venue (or the event zone from Config). The data module converts all of them to epoch milliseconds.
- Base tabs hold the original plan. Edits live only in Changes. The state at time `t` is the base data plus every change with `at` <= `t`.

### 6.1 People
| Column | Meaning |
|---|---|
| `person_id` | Stable id |
| `full_name` | Invented name |
| `preferred_name` | Short name for markers and cards |
| `email` | Fictional address on a reserved example domain |
| `title` | Job title |
| `firm_role` | What they do at the firm in a few words |
| `home_city` | City and country |
| `home_tz` | IANA zone, for example `Asia/Singapore` |
| `ask_me_about` | One line. See constraints in section 9 |
| `avatar` | File name in `site/avatars/` |
| `rsvp_status` | `confirmed` or `unconfirmed` |
| `dietary` | Blank, or one or more neutral food preferences separated by commas. Host view only |
| `hotel_venue_id` | Venues id of their hotel |

### 6.2 Events (shaped like a Google Calendar event)
| Column | Calendar field | Meaning |
|---|---|---|
| `event_id` | `id` | Stable id |
| `title` | `summary` | Event name |
| `description` | `description` | One or two lines |
| `start` | `start.dateTime` | Local date-time |
| `end` | `end.dateTime` | Local date-time |
| `time_zone` | `start.timeZone` | Blank means `event_tz` from Config |
| `venue_id` | `location` | Venues id. The calendar sync maps location text back to a venue |
| `status` | `status` | `confirmed`, `tentative` or `cancelled` |
| `type` | extended property | `session`, `breakfast`, `dinner`, `reception` |
| `is_meal` | extended property | `yes` or blank |
| `dietary_supported` | extended property | Comma list of food preferences the meal covers |

### 6.3 Attendance (one row per person per event; shaped like Calendar attendees)
| Column | Calendar field | Meaning |
|---|---|---|
| `event_id` | parent event | Events id |
| `person_id` | `attendees[].email` via People | People id |
| `response` | `attendees[].responseStatus` | `accepted`, `tentative`, `needsAction`, `declined` |
| `role` | `attendees[].comment` or `organizer` | `host`, `presenter`, `attendee` |

### 6.4 Venues
Holds every place once: origin airports, DC arrival points, hotels, offices, restaurants.

| Column | Meaning |
|---|---|
| `venue_id` | Stable id |
| `name` | Real name for airports and Union Station. Fictional or generic for everything else |
| `type` | `origin`, `arrival`, `hotel`, `office`, `restaurant`, `reception` |
| `code` | Airport or station code where one exists (`DCA`, `IAD`, `BWI`) |
| `neighborhood` | Real DC neighborhood for DC venues |
| `city` | City and country |
| `lat`, `lng` | Decimal degrees. Neighborhood-level for fictional venues, never a real office address |
| `time_zone` | IANA zone |

### 6.5 Travel (arrivals and trips home: flights and trains)
| Column | Meaning |
|---|---|
| `travel_id` | Stable id |
| `person_id` | People id |
| `mode` | `flight` or `train` |
| `carrier`, `number` | Fictional carrier and number |
| `from_venue_id`, `to_venue_id` | Venues ids |
| `sched_depart` | Local time at origin |
| `sched_arrive` | Local time at destination |
| `est_depart`, `est_arrive` | Blank in the base data. Set by Changes rows when a delay is posted |
| `car_id` | Cars id for the ride from arrival point to hotel |
| `car_depart` | Local time the car leaves the arrival point |
| `checked_in` | Local time the person checks in at the hotel. Arrival rows only |
| `direction` | `arrive` or `depart`. Blank means `arrive`. A person has one arrival row and at most one departure row; no departure row means they are staying on |
| `checked_out` | Departure rows only: local time the person checks out of the hotel |
| `car_arrive` | Departure rows only: local time the car reaches the airport or station |

On a departure row, `from_venue_id` is the Washington airport or station and `to_venue_id` is the home airport or station; `car_id` and `car_depart` are the ride from the hotel. `car_depart`, `checked_in`, `checked_out` and `car_arrive` are always Washington time.

### 6.6 Cars
| Column | Meaning |
|---|---|
| `car_id` | Stable id |
| `label` | "Car 2" |
| `vehicle` | `sedan`, `suv`, `van` |
| `capacity` | Passenger seats |
| `driver_name` | Invented name |

### 6.7 Changes
| Column | Meaning |
|---|---|
| `change_id` | Stable id |
| `at` | Local date-time in `event_tz` when the edit was made |
| `author` | Invented host name |
| `entity` | `event`, `travel`, `attendance`, `person`, `car` |
| `entity_id` | Id of the row changed (for attendance: `event_id|person_id`) |
| `field` | Column changed |
| `old_value`, `new_value` | Before and after |
| `message` | Plain sentence for the banner and log |
| `audience` | `attendees`, `host` or `both` |

### 6.8 Config (key and value columns)
| Key | Meaning |
|---|---|
| `firm_name`, `event_name` | Display names |
| `event_tz` | `America/New_York` |
| `start_date`, `end_date` | The three offsite days |
| `staged_moment` | Date-time where the demo parks after the opening |
| `play_seconds` | Length of a full playback |
| `delay_threshold_min` | Default 15 |
| `unconfirmed_window_hours` | Default 24 |
| `car_empty_seats_flag` | Empty seats on one run that raise a flag. 3 in the demo data |
| `tz_shift_threshold_hours` | Default 8 |
| `early_session_before` | Default `09:00` |
| `tight_run_international_min`, `tight_run_domestic_min`, `tight_run_train_min` | Least time between the car reaching the airport or station and departure. Defaults 120, 75 and 20 |
| `demo_domain` | Domain used in calendar export ids. A reserved example domain in the demo data |

## 7. Data module interface (the one swappable piece)

Exactly one file knows where data comes from: `site/src/source.js`. Everything else is source-agnostic.

```js
// site/src/source.js
// Resolves to the full dataset, already validated and normalized.
export async function loadOffsite(options) { /* returns OffsiteData */ }
```

`OffsiteData`:
```js
{
  config:     { firmName, eventName, eventTz, startDate, endDate, stagedMoment, ...thresholds },
  people:     [{ id, fullName, preferredName, email, title, firmRole, homeCity, homeTz,
                 askMeAbout, avatar, rsvpStatus, dietary, hotelVenueId }],
  venues:     [{ id, name, type, code, neighborhood, city, lat, lng, timeZone }],
  events:     [{ id, title, description, start, end, timeZone, venueId, status,
                 type, isMeal, dietarySupported: [] }],
  attendance: [{ eventId, personId, response, role }],
  travel:     [{ id, personId, mode, carrier, number, fromVenueId, toVenueId,
                 schedDepart, schedArrive, estDepart, estArrive, carId, carDepart, checkedIn,
                 direction, checkedOut, carArrive }],
  cars:       [{ id, label, vehicle, capacity, driverName }],
  changes:    [{ id, at, author, entity, entityId, field, oldValue, newValue, message, audience }],
  meta:       { source: 'snapshot' | 'live', fetchedAt, warnings: [] }
}
```

Contract:
- All times are epoch milliseconds. All ids are strings. Missing optional values are `null`, never empty strings.
- `changes` is sorted by `at`. Base records hold original values.
- Bad rows never throw. They are dropped or defaulted and reported in `meta.warnings`.
- The function must work in Node (for tests) when given a `fetch` in `options`.

Load order, for speed on a phone: render at once from a bundled `site/data/snapshot.json`, then fetch the live Sheet in the background and re-render only if it differs. If the Sheet is unreachable, the snapshot stands and the demo still works.

Everything downstream lives in `site/src/model.js` as pure functions with no DOM:
`stateAt(data, t)`, `positionsAt(data, t)`, `arrivalsBoard(data, t)`, `exceptionsAt(data, t)`, `changeLog(data, t)`, `departuresBoard(data, t)`, `planAt(data, t)`, `itineraryFor(data, personId, t)`, `toICS(data, personId, t)`.

To read from another source, write a new `source.js` that returns the same object. For example, Events and Attendance could come straight from the Google Calendar API using the field mapping in sections 6.2 and 6.3. Calendar credentials cannot sit in a public page, so that would need a small server-side function to hold them. No other file would change.

## 8. Technical shape

- Static site, no build step, no framework. ES modules loaded with `<script type="module">`.
- Leaflet 1.9.4 from a CDN with a pinned integrity hash. OpenStreetMap standard tiles, washed pale with a CSS filter, with attribution shown.
- Tests: `node --test tests/*.test.js` covering the CSV parser, time zone conversion, `stateAt`, each exception rule, and `.ics` output.
- Budget: under 350 KB before map tiles and avatars, counted as file size on disk. Avatars under 20 KB each.
- Checked at 390 px wide with screenshots (`node tools/screenshots.mjs`).
- Deploy: the `site/` folder goes to any static host as it is.

Layout:
```
offsite-itinerary-demo/
  SPEC.md
  README.md
  data/sheet/*.csv        one file per tab, the import source for the Google Sheet
  site/
    index.html
    styles.css
    src/source.js         the swappable data module
    src/model.js          pure logic
    src/time.js, ics.js, map.js, attendee.js, host.js, common-ground.js
    data/snapshot.json
    avatars/
  tests/
  tools/                  validator, snapshot builder, local server, screenshots
  apps-script/            optional Google Calendar sync
```

## 9. Hard constraints

- All people, the firm and bios are invented. No real company names, logos or office addresses. That includes airlines and hotels: carriers and hotel names are fictional.
- Airports and Union Station are real public places and keep their real names. Other venues use real DC neighborhoods with fictional or generic names and neighborhood-level coordinates.
- The firm name and each full name are searched before use, to avoid matching a real firm or a real executive.
- Avatars are illustrated and clearly not photos of real people.
- Map position is derived from the schedule, never from device location.
- No "ask me about" line or Common Ground prompt may reveal age, family status, health, religion or politics.
- Dietary values are limited to neutral food preferences (for example vegetarian, vegan, pescatarian, no shellfish). No values that signal religion or a medical condition. Dietary data appears only in the host view.
- No chat, no photo sharing, no login. The host view sits behind a simple toggle.
- No em dashes anywhere in UI copy, data or docs.
- The published Sheet CSV is public to anyone with the link. That is acceptable only because every row is fictional. The Sheet holds nothing else.
- No analytics or third-party scripts beyond the map library and tiles.
- The page carries a short visible note that the firm, people and events are fictional.

## 10. Calendar sync (optional)

A Google Apps Script, `apps-script/CalendarSync.gs`, can make a Google Calendar the place where events are added, moved and cancelled. It copies calendar edits into the Events and Changes tabs, and the site keeps reading the Sheet, so no site code changes and no API key is needed. A moved event or a new place becomes rows in Changes, a deleted event becomes `cancelled`, and no row is ever deleted. Setup and limits are in `apps-script/README.md`.
