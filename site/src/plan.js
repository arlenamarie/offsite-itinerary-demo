// Attendee view, Plan tab: every step of the offsite as one running list per
// day (each takeoff, landing and car run, then each event). It plays with the
// timeline: steps fade once they have happened, the one in progress is
// outlined, and while playback runs the list keeps the next step in view.
import { planAt, eventStartFor, stateAt } from './model.js';
import { fmtTime, fmtDay, dayKey } from './time.js';
import { esc, setHtml, avatarButton } from './dom.js';
import { iconSvg } from './icons.js';
import { timeRange } from './attendee.js';

const KIND_LABEL = { depart: 'Departure', arrive: 'Arrival', car: 'Car', session: 'Session', breakfast: 'Breakfast', dinner: 'Dinner', reception: 'Reception' };

export function createPlan(ctx) {
  let root;
  let pickedDay = null; // a day the viewer tapped
  let playheadDay = null;
  let followed = null; // the step last scrolled to
  return {
    id: 'plan', label: 'Plan',
    mount(el) {
      root = el;
      el.addEventListener('click', (e) => {
        const day = e.target.closest('[data-day]');
        if (day) { pickedDay = day.dataset.day; ctx.rerender(); return; }
        if (e.target.closest('[data-person]')) return; // handled by the app
        const step = e.target.closest('[data-step]');
        if (!step) return;
        pickedDay = null;
        const start = step.dataset.event ? eventStartFor(ctx.data(), step.dataset.event, ctx.now()) : Number(step.dataset.start);
        ctx.seek(start, { keepFocus: Boolean(step.dataset.event) });
        if (step.dataset.event) ctx.focusVenue(step.dataset.venue);
      });
    },
    render(t) {
      const data = ctx.data();
      const tz = data.config.eventTz;
      const state = stateAt(data, t);
      const items = planAt(data, t);
      const days = [...new Set(items.map((x) => x.day))];
      // The day tab follows the playhead. A tapped day holds until the playhead moves to another day.
      const today = dayKey(t, tz);
      const current = days.includes(today) ? today : today < days[0] ? days[0] : days[days.length - 1];
      if (current !== playheadDay) { playheadDay = current; pickedDay = null; }
      const shown = pickedDay ?? current;
      const tabs = days.map((d) => `<button type="button" data-day="${d}" aria-pressed="${d === shown}">${esc(fmtDay(items.find((x) => x.day === d).start, tz))}</button>`).join('');
      const cards = items.filter((x) => x.day === shown).map((x) => {
        const time = x.end === null || x.kind === 'car' ? fmtTime(x.start, tz) : timeRange(x.start, x.end, tz);
        const flag = x.phase === 'now' ? '<span class="chip chip-now">Now</span>' : x.upNext ? '<span class="chip chip-next">Next</span>' : '';
        const kind = x.kind === 'event' ? x.type : x.kind;
        const was = x.was ? `<span class="chip chip-updated">Updated</span><span class="was">was <s>${esc(x.was)}</s></span>`
          : x.updated ? '<span class="chip chip-updated">Updated</span>'
            : x.edits?.length ? `<span class="chip chip-updated">Updated</span><span class="was">was ${x.edits.filter((e) => e.prop !== 'end').map((e) => `<s>${esc(e.was)}</s>`).join(' ')}</span>` : '';
        const faces = x.people.map((id) => state.person.get(id)).filter(Boolean).map((p) => avatarButton(p, 24, x.maybe?.includes(p.id) ? ' av-maybe' : '')).join('');
        return `<article class="card pl pl-${x.phase} pl-${x.kind}${x.upNext ? ' pl-upnext' : ''}${x.status === 'cancelled' ? ' ev-cancelled' : ''}" data-id="${esc(x.id)}">
          <button type="button" class="pl-main" data-step data-start="${x.start}"${x.eventId ? ` data-event="${esc(x.eventId)}" data-venue="${esc(x.venueId)}"` : ''}>
            <span class="pl-icon">${iconSvg(x.icon)}</span>
            <span class="pl-text">
              <span class="ev-time">${esc(time)}${flag}</span>
              <span class="ev-title">${esc(x.title)}</span>
              <span class="ev-where">${esc(x.sub)}</span>
              <span class="ev-tags"><span class="chip chip-${kind}">${KIND_LABEL[kind]}</span>${x.status === 'tentative' ? '<span class="chip">Optional</span>' : ''}${x.status === 'cancelled' ? '<span class="chip chip-updated">Cancelled</span>' : ''}${was}</span>
            </span>
          </button>
          <div class="faces" aria-label="${x.people.length} ${x.people.length === 1 ? 'person' : 'people'}">${faces}</div>
        </article>`;
      }).join('');
      setHtml(root, `<div class="days" role="group" aria-label="Day">${tabs}</div><div class="cards">${cards}</div><p class="hint">Tap a step to move the map to that moment. Tap a face for that person's own plan.</p>`);

      // Five day tabs do not fit a phone, so keep the selected one inside the row.
      const row = root.querySelector('.days');
      const on = row?.querySelector('[aria-pressed="true"]');
      if (on && (on.offsetLeft < row.scrollLeft || on.offsetLeft + on.offsetWidth > row.scrollLeft + row.clientWidth)) row.scrollLeft = on.offsetLeft - 8;

      // While playback runs, keep the step in progress (or the next one) in view.
      const target = items.find((x) => x.phase === 'now') ?? items.find((x) => x.upNext);
      if (ctx.playing() && target && target.id !== followed && !pickedDay) {
        followed = target.id;
        const el = root.querySelector(`[data-id="${CSS.escape(target.id)}"]`);
        if (el) {
          // On a phone the map is stuck to the top of the screen, so the step
          // goes just beneath it; on a wide screen the map sits beside the list.
          const stage = document.querySelector('.stage');
          const under = matchMedia('(min-width: 900px)').matches ? 12 : stage.getBoundingClientRect().height + 8;
          scrollBy({ top: el.getBoundingClientRect().top - under, behavior: ctx.reducedMotion ? 'auto' : 'smooth' });
        }
      }
      if (!ctx.playing()) followed = null;
    },
  };
}
