# Calendar to Sheet sync

`CalendarSync.gs` makes a Google Calendar the place where offsite events are added, moved and
cancelled. It copies them into the Sheet, and the website keeps reading the Sheet. No website code
changes, and no API key or billing is involved.

The part that decides what to write is plain logic with no Google services in it, and is covered
by tests that run on a computer (`tests/calendar-sync.test.js`, against the demo dataset). The part
that talks to the Sheet and the calendar runs only inside Google.

Known gap: the script does not check a moved event against the trips home. An event dragged later
can end after the cars to the airport have left, and nothing flags it.

## What it does

| In the calendar | In the Sheet | On the website |
|---|---|---|
| Move an event's time | Two rows in Changes (`start`, `end`); the Events row keeps the first time | "Updated", old time struck through, a banner for the people on it |
| Change the location to another venue | A `venue_id` row in Changes | "Updated", new place |
| Type a location the Sheet does not know | A new row in Venues from a map lookup, if it is within 15 km | The event has a pin; the Sync log asks you to check it |
| Delete an event | A `status` row in Changes saying `cancelled`. No row is ever deleted | "Cancelled" |
| Restore a deleted event from the calendar's trash | A `status` row putting it back | Back on |
| Rename an event or edit its description | The Events row is edited in place | New wording, no "Updated" |
| Add an event | A new Events row, and an Attendance row for every person | A new event with everyone on it |

Not copied, with a line in the "Sync log" tab saying why: all-day events, events with no title or
no location, events outside the offsite dates (through the day after `end_date`), locations a map
lookup cannot find or finds too far away, and the later dates of a repeating event.

## What it cannot know

A calendar has no place for who attends, travel, cars or dietary needs. Those tabs stay hand-kept.
A new event starts with everyone on it as `accepted` (a setting), its type guessed from the title
(breakfast, dinner, reception, otherwise session), and no dietary options, so the host view flags a
new meal until `dietary_supported` is filled in.

## Where an edit lands on the timeline

The website plays through a fictional week. A real edit happens before that week begins, so the
script stamps each change with a moment in the story: `staged_moment` from Config (the moment the
demo opens on), or `change_moment` in "Sync settings" if that is filled in. If the event already
has a later change, the new one lands one minute after it, so the calendar always wins.

## Tabs it adds

- **Sync settings**: `calendar_name`, `change_moment`, `change_author`, `new_event_attendance`,
  `new_event_response`, `max_km_from_centre`, each with a note.
- **Sync log**: what the script did and what it held back.

If the whole Sheet is published to the web, these two tabs are public as well. They hold only
fictional event names. The script never writes an email address or a calendar address to the Sheet.

## Safety

- It finds tabs by name and columns by header, never by position. Moving columns is safe.
  Renaming a tab or a header it uses stops it with a message naming what is missing.
- If the calendar holds none of the Sheet's events (wrong calendar, or an emptied one), it changes
  nothing and says so. An empty calendar cannot cancel the offsite.
- "Sync now" does nothing until "Set up" has run once.
- It asks Google for access to this one Sheet only (`@OnlyCurrentDoc`), plus the calendar, the map
  lookup and permission to run on a timer.

## Setting it up

Do this signed in to Google as the account that owns the calendar. That account must be an editor
on the Sheet. Try it on a copy of the Sheet first.

1. Open the Sheet. Extensions, Apps Script.
2. Delete the few lines of sample code, paste in all of `CalendarSync.gs`, and save.
3. Go back to the Sheet and reload the page. A menu called **Offsite sync** appears after Help.
4. Offsite sync, **1. Set up**. Google asks for permission the first time. This creates a
   calendar (named in the "Sync settings" tab; "Quillmere Offsite" in the demo) and puts the
   Sheet's events in it.
5. Offsite sync, **2. Sync now**. It should say the Sheet already matches the calendar.
6. Move one event in the calendar, then **2. Sync now** again, and look at the Changes tab.
7. Offsite sync, **3. Turn on automatic sync**. It then runs every 5 minutes, and straight away
   when the calendar changes if Google accepts that trigger for this calendar.

## After the Sheet changes

The CSV files in `data/sheet` and the bundled snapshot in `site/data` are the first version of the
data. Once the sync writes to the Sheet, the Sheet is ahead of them. The website reads the live
Sheet and falls back to the snapshot only when the Sheet cannot be read.
