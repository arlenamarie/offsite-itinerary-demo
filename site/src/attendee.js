// Attendee view: the itinerary by day, the people list, the person card and
// the change banner. Everything is drawn from the model at the playhead time.
import { agenda, itineraryFor, positionsAt, stateAt, attendeeNotice, eventStartFor } from './model.js';
import { fmtTime, fmtDay, dayKey, durationWords } from './time.js';
import { esc, setHtml, avatar, avatarButton } from './dom.js';

const TYPE_LABEL = { session: 'Session', breakfast: 'Breakfast', dinner: 'Dinner', reception: 'Reception' };

// "4:00 to 5:00 PM", "11:00 AM to 12:30 PM"
export function timeRange(start, end, tz) {
  const a = fmtTime(start, tz);
  const b = fmtTime(end, tz);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} to ${b}` : `${a} to ${b}`;
}

function updatedChip(edits) {
  if (!edits.length) return '';
  const was = edits.filter((e) => e.prop !== 'end').map((e) => `<s>${esc(e.was)}</s>`).join(' ');
  return `<span class="chip chip-updated">Updated</span>${was ? `<span class="was">was ${was}</span>` : ''}`;
}

// ---------- Itinerary tab ----------
export function createItinerary(ctx) {
  let root;
  let pickedDay = null; // a day the viewer tapped
  let playheadDay = null;
  return {
    id: 'itinerary', label: 'Itinerary',
    mount(el) {
      root = el;
      el.addEventListener('click', (e) => {
        const day = e.target.closest('[data-day]');
        if (day) { pickedDay = day.dataset.day; ctx.rerender(); return; }
        if (e.target.closest('[data-person]')) return; // handled by the app
        const card = e.target.closest('[data-event]');
        if (card) {
          pickedDay = null;
          ctx.seek(eventStartFor(ctx.data(), card.dataset.event, ctx.now()), { keepFocus: true });
          ctx.focusVenue(card.dataset.venue);
        }
      });
    },
    render(t) {
      const data = ctx.data();
      const tz = data.config.eventTz;
      const items = agenda(data, t);
      const days = [...new Set(items.map((x) => x.day))];
      // The day tab follows the playhead. A tapped day holds until the playhead moves to another day.
      const today = dayKey(t, tz);
      const current = days.includes(today) ? today : today < days[0] ? days[0] : days[days.length - 1];
      if (current !== playheadDay) { playheadDay = current; pickedDay = null; }
      const shown = pickedDay ?? current;
      const tabs = days.map((d) => {
        const first = items.find((x) => x.day === d).event.start;
        return `<button type="button" data-day="${d}" aria-pressed="${d === shown}">${esc(fmtDay(first, tz))}</button>`;
      }).join('');
      const cards = items.filter((x) => x.day === shown).map((x) => {
        const e = x.event;
        const faces = x.attendees.map((a) => avatarButton(a.person, 26, a.response === 'accepted' ? '' : ' av-maybe')).join('');
        return `<article class="card ev ev-${x.phase}${e.status === 'cancelled' ? ' ev-cancelled' : ''}">
          <button type="button" class="ev-main" data-event="${esc(e.id)}" data-start="${e.start}" data-venue="${esc(e.venueId)}">
            <span class="ev-time">${esc(timeRange(e.start, e.end, tz))}${x.phase === 'now' ? '<span class="chip chip-now">Now</span>' : ''}</span>
            <span class="ev-title">${esc(e.title)}</span>
            <span class="ev-where">${esc(x.venue.name)}${x.venue.neighborhood ? `, ${esc(x.venue.neighborhood)}` : ''}</span>
            <span class="ev-tags"><span class="chip chip-${e.type}">${TYPE_LABEL[e.type]}</span>${e.status === 'tentative' ? '<span class="chip">Optional</span>' : ''}${e.status === 'cancelled' ? '<span class="chip chip-updated">Cancelled</span>' : ''}${updatedChip(x.edits)}</span>
          </button>
          <div class="faces" aria-label="${x.attendees.length} attending">${faces}</div>
        </article>`;
      }).join('');
      setHtml(root, `<div class="days" role="group" aria-label="Day">${tabs}</div><div class="cards">${cards}</div><p class="hint">Tap an event to move the map to that moment. Tap a face for that person's own plan.</p>`);
    },
  };
}

// ---------- People tab ----------
function whereabouts(state, pos, tz) {
  if (!pos) return '';
  if (pos.gone) return 'Left for home';
  if (pos.moving) {
    const to = state.venue.get(pos.toVenueId);
    if (pos.outbound) return `Leaving for ${to.city?.split(',')[0] ?? to.name}`;
    if (pos.mode === 'flight') return `In the air to ${to.code ?? to.name}`;
    if (pos.mode === 'train') return `On the train to ${to.name}`;
    return `In a car to ${to.name}`;
  }
  const v = state.venue.get(pos.venueId);
  return v.type === 'origin' ? `Not yet left ${v.city?.split(',')[0] ?? v.name}` : `At ${v.name}`;
}

export function createPeople(ctx) {
  let root;
  return {
    id: 'people', label: 'People',
    mount(el) { root = el; },
    render(t) {
      const data = ctx.data();
      const state = stateAt(data, t);
      const positions = new Map(positionsAt(data, t).map((p) => [p.personId, p]));
      const rows = state.people.map((p) => `<button type="button" class="card person-row" data-person="${esc(p.id)}">
        ${avatar(p, 44)}
        <span class="pr-text"><span class="pr-name">${esc(p.fullName)}</span><span class="pr-title">${esc(p.title)}, ${esc(p.homeCity)}</span><span class="pr-where">${esc(whereabouts(state, positions.get(p.id), data.config.eventTz))}</span></span>
      </button>`).join('');
      setHtml(root, `<div class="cards">${rows}</div>`);
    },
  };
}

// ---------- Person card ----------
// Times show Washington time, and the person's home time when it differs.
function dual(ms, eventTz, homeTz, same) {
  return same ? fmtTime(ms, eventTz) : `${fmtTime(ms, eventTz)} in DC, ${fmtTime(ms, homeTz)} at home`;
}

export function personCardHtml(data, personId, t) {
  const plan = itineraryFor(data, personId, t);
  if (!plan) return '';
  const p = plan.person;
  const tz = data.config.eventTz;
  const same = plan.aheadHours === 0;
  const zone = same ? 'Same time as Washington, DC' : `Home is ${plan.aheadWords.replace('ahead', 'ahead of DC').replace('behind', 'behind DC')}`;
  let lastDay = null;
  const rows = plan.items.map((item) => {
    const day = fmtDay(item.start, tz);
    const head = day !== lastDay ? `<h3 class="pc-day">${esc(day)}</h3>` : '';
    lastDay = day;
    if (item.kind === 'travel') {
      const tr = item.travel;
      const verb = tr.mode === 'train' ? 'Train' : 'Flight';
      if (item.home) {
        const changed = item.delayed ? `<span class="chip chip-updated">${item.edits.some((e) => e.prop === 'number') ? 'Rebooked' : 'Delayed'}</span><span class="was">was <s>${esc(fmtTime(tr.schedDepart, tz))}</s></span>` : '';
        return `${head}<li class="pc-item pc-${item.phase}">
        <span class="pc-title">${verb} home from ${esc(item.from.code ?? item.from.name)} to ${esc(item.to.city?.split(',')[0] ?? item.to.name)}</span>
        <span class="pc-meta">${esc(tr.carrier)} ${esc(tr.number)}. Arrives ${esc(fmtTime(item.end, item.to.timeZone))} local time.</span>
        <span class="pc-time">Leaves ${esc(dual(item.start, tz, p.homeTz, same))} ${changed}</span>
        ${item.car ? `<span class="pc-meta">${esc(item.car.label)} leaves ${esc(item.hotel?.name ?? 'the hotel')} at ${esc(fmtTime(tr.carDepart, tz))}</span>` : ''}
      </li>`;
      }
      const delay = item.delayed ? `<span class="chip chip-updated">Delayed</span><span class="was">was <s>${esc(fmtTime(tr.schedArrive, tz))}</s></span>` : '';
      return `${head}<li class="pc-item pc-${item.phase}">
        <span class="pc-title">${verb} from ${esc(item.from.city?.split(',')[0] ?? item.from.name)} to ${esc(item.to.code ?? item.to.name)}</span>
        <span class="pc-meta">${esc(tr.carrier)} ${esc(tr.number)}. Leaves ${esc(fmtTime(item.start, item.from.timeZone))} local time.</span>
        <span class="pc-time">Arrives ${esc(dual(item.end, tz, p.homeTz, same))} ${delay}</span>
        ${item.car ? `<span class="pc-meta">${esc(item.car.label)} at ${esc(fmtTime(tr.carDepart, tz))} to ${esc(item.hotel?.name ?? 'the hotel')}</span>` : ''}
      </li>`;
    }
    const answer = item.response === 'accepted' ? '' : `<span class="chip">${item.response === 'tentative' ? 'Maybe' : 'Not answered'}</span>`;
    const role = item.role === 'attendee' ? '' : `<span class="chip chip-role">${item.role === 'host' ? 'Hosting' : 'Presenting'}</span>`;
    return `${head}<li class="pc-item pc-${item.phase}">
      <span class="pc-title">${esc(item.event.title)} ${role}${answer}</span>
      <span class="pc-time">${esc(dual(item.start, tz, p.homeTz, same))} ${updatedChip(item.edits)}</span>
      <span class="pc-meta">${esc(item.venue.name)}${item.venue.neighborhood ? `, ${esc(item.venue.neighborhood)}` : ''}. ${esc(durationWords(item.end - item.start))}.</span>
    </li>`;
  }).join('');
  return `<div class="pc" data-card="${esc(p.id)}">
    <button type="button" class="sheet-close" data-close aria-label="Close">Close</button>
    <div class="pc-head">${avatar(p, 72)}<div><h2>${esc(p.fullName)}</h2><p class="pc-role">${esc(p.title)}</p><p class="pc-sub">${esc(p.firmRole)}</p></div></div>
    <p class="pc-home">${esc(p.homeCity)}. ${esc(zone)}.</p>
    ${p.askMeAbout ? `<p class="pc-ask"><span>Ask me about</span>${esc(p.askMeAbout)}</p>` : ''}
    <div class="pc-actions" data-actions></div>
    <ul class="pc-list">${rows}</ul>
    <p class="hint">Staying at ${esc(plan.hotel?.name ?? 'the hotel')}${plan.hotel?.neighborhood ? `, ${esc(plan.hotel.neighborhood)}` : ''}.${plan.staysOn ? ' Staying on in Washington after the offsite; no trip home is booked.' : ''}</p>
  </div>`;
}

// A short list, shown when a merged map marker with several people is tapped.
export function peopleListHtml(data, ids, t) {
  const state = stateAt(data, t);
  const positions = new Map(positionsAt(data, t).map((p) => [p.personId, p]));
  const rows = ids.map((id) => state.person.get(id)).filter(Boolean).map((p) => `<button type="button" class="card person-row" data-person="${esc(p.id)}">
    ${avatar(p, 44)}<span class="pr-text"><span class="pr-name">${esc(p.fullName)}</span><span class="pr-title">${esc(p.title)}</span></span></button>`).join('');
  const place = whereabouts(state, positions.get(ids[0]), data.config.eventTz);
  return `<div class="pc"><button type="button" class="sheet-close" data-close aria-label="Close">Close</button><h2>${ids.length} people</h2><p class="pc-home">${esc(place)}</p><div class="cards">${rows}</div></div>`;
}

// ---------- Change banner ----------
export function createNotice(ctx, el) {
  const dismissed = new Set();
  el.addEventListener('click', (e) => { if (e.target.closest('[data-dismiss]')) { dismissed.add(el.dataset.change); ctx.rerender(); } });
  return {
    render(t) {
      const c = ctx.view() === 'attendee' ? attendeeNotice(ctx.data(), t, dismissed) : null;
      if (!c) { if (!el.hidden) el.hidden = true; return; }
      el.dataset.change = c.id;
      setHtml(el, `<span class="chip chip-updated">Updated</span><span class="notice-text">${esc(c.message)}</span><button type="button" data-dismiss aria-label="Dismiss this update">Dismiss</button>`);
      if (el.hidden) el.hidden = false;
    },
  };
}
