# Notes for AI coding assistants

This file briefs an AI coding assistant that has been asked to work on this project. People should
start with [README.md](README.md).

## What this is

A static itinerary site for a multi-day offsite. A Google Sheet is the backend, read as published
CSV. There is no build step, no framework, no server and no dependencies. Keep it that way unless
the person you are working for asks otherwise.

Read [SPEC.md](SPEC.md) before changing behaviour. Section 6 is the data model and section 9 lists
the rules the project keeps.

## Where things live

- `site/src/source.js` is the only file that knows where data comes from. It returns one
  normalized object; everything else works on that object.
- `site/src/model.js` is pure logic with no DOM: state at a moment, positions, boards, exceptions,
  the plan, the calendar export. Put new rules here, with a test.
- `site/src/app.js`, `map.js`, `plan.js`, `attendee.js` and `host.js` draw the views.
- `data/sheet/*.csv` mirrors the Sheet, one file per tab. `site/data/snapshot.json` is built from it.
- `apps-script/CalendarSync.gs` is an optional Google Calendar sync. Its first half is plain logic
  that the tests load directly; its second half runs only inside Google.

## Working rules

- The base tabs hold the original plan. An edit to the plan is a row in the Changes tab, never an
  overwrite of the base row. That is how the site shows what changed.
- Tabs and columns are found by name, never by position. Do not rename a tab or a header without
  updating `site/src/source.js`, `tools/lib.mjs` and the sync script together.
- Date-times are local wall time as text, like `2027-04-20T19:30`, read in the time zone of the
  place they describe. Time zone maths goes through `site/src/time.js`, which uses `Intl`. Do not
  hard-code an offset.
- Positions on the map come from the schedule. Do not add geolocation, analytics, cookies or
  third-party scripts.

## Before you say a change is done

```
node --test tests/*.test.js
node tools/validate.mjs
node tools/build-snapshot.mjs     (after any change to data/sheet)
node tools/serve.mjs              (then look at the page, at 390 px wide first)
```

The validator also checks that the demo's own example problems are present in the data, and it
rejects em dashes and en dashes in any text file. With someone's own event data, the "Seeding"
errors are expected; the others are not.

## Care with real data

A published Google Sheet can be read by anyone who has its link, and this site has no sign-in. If
the person you are working for wants to use real names, contact details or dietary needs, tell
them that first, and do not publish or deploy anything containing real personal data without
their clear say-so.
