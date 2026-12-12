# Offsite itinerary demo

An itinerary app for a multi-day executive offsite. Attendees see their own trip and schedule; the
host sees everyone at once, with the problems that need attention raised automatically. The data
lives in a Google Sheet, so changing a cell changes the site.

**Live demo:** https://offsite-itinerary-demo.netlify.app

The demo follows twelve executives flying into Washington, DC for a three day offsite. **Every
person, firm, airline, hotel and restaurant in it is invented.** Airports and train stations keep
their real names.

![Attendee view: the map, the playback controls and the plan](docs/screenshots/12-desktop-attendee.jpg)

![Host view: the exceptions list](docs/screenshots/13-desktop-host.jpg)

## What it does

**Press Play and the whole event runs in under a minute,** on a map and a timeline.

Attendee view

- **Map.** Each person is a badge. Before they arrive they wait on the map edge, in the true
  direction they are travelling from, with a plane, train or car icon and a landing time. Then
  they travel in, check in, and move between venues as the schedule says.
- **Plan.** One running list of every flight, car run and event. It follows the playhead: past
  steps fade, the current one is marked.
- **Person card.** One attendee's own trip and schedule, in event time and in their home time,
  with a calendar file (`.ics`) to download.
- **Changes.** When something moves, the people affected see the new time with the old one struck
  through.

Host view

- **Arrivals and Departures boards.** Who is in the air, in a car, checked in, or gone.
- **Exceptions.** Raised from the data, most urgent first: a delayed arrival that misses a
  session, a car over capacity, a car running nearly empty, an unconfirmed attendee, a meal that
  does not cover someone's dietary needs, a long time zone shift before an early session, and a
  tight run to the airport.
- **Change log.** Every change, with when it was made and who was told.

## How it works

```
Google Calendar  --(optional Apps Script)-->  Google Sheet  --(published CSV)-->  static site
```

- **The Sheet is the backend.** Eight tabs: People, Events, Attendance, Venues, Travel, Cars,
  Changes and Config. The site reads them as published CSV each time it loads.
- **The site is static.** Plain HTML, CSS and JavaScript modules. No build step, no framework, no
  server, no API keys. The map is [Leaflet](https://leafletjs.com) with OpenStreetMap tiles.
- **Changes are data.** The base tabs hold the original plan. Each edit is a row in the Changes
  tab, applied in time order, which is how the site can show what changed and when.
- **It fails safe.** The site draws first from a bundled copy of the data
  (`site/data/snapshot.json`), then checks the Sheet. If the Sheet cannot be reached, the bundled
  copy stands.
- **Calendar sync is optional.** A Google Apps Script can copy edits from a Google Calendar into
  the Sheet, so events are managed in a calendar. See [apps-script/README.md](apps-script/README.md).

The design, the data model and the rules the demo keeps are in [SPEC.md](SPEC.md).

## Run it locally

You need [Node.js](https://nodejs.org) 20 or later. Nothing is installed; there are no
dependencies.

| Command | What it does |
|---|---|
| `node tools/serve.mjs` | Serves the site at http://localhost:5173 |
| `node --test tests/*.test.js` | Runs the tests |
| `node tools/validate.mjs` | Checks the CSV data in `data/sheet` |
| `node tools/build-snapshot.mjs` | Rebuilds the bundled copy of the data from the CSV files |
| `node tools/screenshots.mjs` | Recaptures every screen with headless Chrome |

Useful addresses while previewing: add `?t=2027-04-20T16:05` to open at a given moment, `#host`
for the host view, `&tab=exceptions` to open a tab, and `&live=0` to use only the bundled data.

## Use it for your own event

1. **Create the Sheet.** In Google Sheets, start a blank spreadsheet and import each file in
   `data/sheet` as its own tab (File, Import, Upload, "Insert new sheet(s)"). Untick "Convert text
   to numbers, dates, and formulas", or Sheets will rewrite the dates. Each tab is named after its
   file, which is what the site expects.
2. **Publish it.** File, Share, Publish to web, Entire Document. Copy the link.
3. **Point the site at it.** In `site/src/source.js`, put your published link in `pubBase` and
   each tab's `gid` (the number at the end of the address when that tab is open) in `gids`.
4. **Replace the data.** Edit the tabs with your own people, venues, travel and events. The
   columns are described in [SPEC.md](SPEC.md), section 6. Keep the tab names and column headers;
   the order of columns and rows does not matter.
5. **Refresh the bundled copy.** Export your tabs over the files in `data/sheet` and run
   `node tools/build-snapshot.mjs`, so the first thing a visitor sees is your data.
6. **Deploy.** Upload the `site` folder to any static host. Netlify, GitHub Pages and Cloudflare
   Pages all work, since there is nothing to build: the folder is the site. One file is
   host-specific. `site/_headers` asks search engines not to index any file, in the format Netlify
   and Cloudflare Pages read. On other hosts the page itself still carries the same request, but
   the data file and the images are not covered unless you set that header your host's own way.

Things to know before you do:

- **A published Sheet is public.** Anyone with the link can read every tab. The demo is built for
  invented data. Do not put real names, contact details or dietary needs in a published Sheet.
- **The host view is a toggle, not a login.** There is no sign-in and no access control.
- **Dates are text.** Write date-times as `2027-04-20T19:30`, in the local time of the place they
  describe, and start the cell with an apostrophe so Sheets leaves it alone.
- **The validator is strict about the demo.** `node tools/validate.mjs` also checks that the demo's
  own example problems are present, so it reports errors on other data that are safe to ignore.

## Adapt it with an AI coding assistant

The project is small and has no build step, which makes it easy for an AI coding assistant to
work on. Clone the repository, open the folder in your assistant, and give it a task. A good
first message:

```
Read README.md, SPEC.md and AGENTS.md. Then help me adapt this demo to my own event:
[how many people, which city, how many days, and what you want the host view to flag].
Start by telling me what you would change in the data and what you would leave alone.
```

[AGENTS.md](AGENTS.md) is a briefing for the assistant: where things live, the rules the project
keeps, and what to run before calling a change done. Many assistants read a file of that name on
their own. If yours does not, the message above points it there.

Two habits that pay off: ask the assistant to run the tests after each change, and keep invented
data in the Sheet until you have decided how real data would be protected.

## Project layout

```
site/            the page: index.html, styles.css, src/ (ES modules), avatars/, data/snapshot.json
data/sheet/      one CSV per Sheet tab
apps-script/     optional Google Calendar sync, and how to set it up
tests/           node --test suites for the data module, the model and the sync logic
tools/           validator, snapshot builder, local server, screenshot and video capture
docs/screenshots every screen at phone width, plus two desktop views
SPEC.md          design, data model and constraints
AGENTS.md        briefing for an AI coding assistant
```

Only one file knows where the data comes from: `site/src/source.js`. Everything else works on the
object it returns, so the Sheet can be swapped for another source by rewriting that file.

## Privacy by design

- Positions on the map are worked out from the schedule. The page never asks for a device's
  location.
- No analytics, no cookies and no third-party scripts beyond the map library and its tiles.
- The page asks search engines not to index it.

## Licence

MIT. See [LICENSE](LICENSE).

Map data from [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
