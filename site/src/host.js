// Host view: the arrivals board, the exceptions list and the change log.
// All three are computed by the model at the playhead time. This is a view
// switch for the demo, reached from the header toggle or the #host link.
import { arrivalsBoard, departuresBoard, exceptionsAt, changeLog, stateAt } from './model.js';
import { fmtTime, fmtDay, durationWords } from './time.js';
import { esc, setHtml, avatar, avatarButton } from './dom.js';

const STATUS_TILES = [['scheduled', 'Scheduled'], ['transit', 'In transit'], ['landed', 'Landed'], ['enroute', 'En route'], ['checkedin', 'Checked in']];

// ---------- Arrivals board ----------
export function createArrivals(ctx) {
  let root;
  return {
    id: 'arrivals', label: 'Arrivals',
    mount(el) { root = el; },
    render(t) {
      const data = ctx.data();
      const tz = data.config.eventTz;
      const board = arrivalsBoard(data, t);
      const tiles = STATUS_TILES.map(([status, label]) => {
        const n = board.rows.filter((r) => r.status === status).length;
        return `<div class="tile tile-${status}${n ? '' : ' tile-zero'}"><strong>${n}</strong><span>${label}</span></div>`;
      }).join('');
      const groups = board.groups.map((g) => `<section class="grp"><h3 class="grp-head">${esc(g.label)}<span>${g.rows.length}</span></h3><div class="cards">${g.rows.map((r) => {
        const from = r.from.city?.split(',')[0] ?? r.from.name;
        const eta = r.delayed
          ? `<span class="arr-eta arr-late">${esc(fmtTime(r.eta, tz))}</span><span class="was"><s>${esc(fmtTime(r.schedArrive, tz))}</s></span><span class="chip chip-alert">Delayed ${esc(durationWords(r.eta - r.schedArrive))}</span>`
          : `<span class="arr-eta">${esc(fmtTime(r.eta, tz))}</span>`;
        const next = r.status === 'checkedin' ? `Checked in ${esc(fmtTime(r.checkedIn, tz))} at ${esc(r.hotel?.name ?? 'the hotel')}`
          : r.status === 'enroute' ? `${esc(r.car?.label ?? 'Car')} left ${esc(fmtTime(r.carDepart, tz))}, due at ${esc(r.hotel?.name ?? 'the hotel')} ${esc(fmtTime(r.checkedIn, tz))}`
            : `${esc(r.car?.label ?? 'No car')}${r.car ? ` (${esc(r.car.driverName ?? '')})` : ''} picks up ${esc(fmtTime(r.carDepart, tz))} for ${esc(r.hotel?.name ?? 'the hotel')}`;
        return `<article class="card arr arr-${r.status}">
          ${avatarButton(r.person, 40)}
          <div class="arr-body">
            <div class="arr-top"><span class="arr-name">${esc(r.person.fullName)}</span><span class="chip st-${r.status}">${esc(r.label)}</span></div>
            <div class="arr-line"><span class="arr-point">${esc(r.to.code ?? r.to.name)}</span>${eta}</div>
            <div class="arr-meta">${r.travel.mode === 'train' ? 'Train' : 'Flight'} from ${esc(from)}, ${esc(r.travel.carrier)} ${esc(r.travel.number)}</div>
            <div class="arr-meta">${next}</div>
          </div>
        </article>`;
      }).join('')}</div></section>`).join('');
      setHtml(root, `<div class="tiles">${tiles}</div>${groups}`);
    },
  };
}

// ---------- Departures board ----------
const HOME_TILES = [['scheduled', 'At hotel'], ['checkedout', 'Checked out'], ['enroute', 'On the way'], ['atport', 'At airport'], ['departed', 'Departed']];

export function createDepartures(ctx) {
  let root;
  return {
    id: 'departures', label: 'Departures',
    mount(el) { root = el; },
    render(t) {
      const data = ctx.data();
      const tz = data.config.eventTz;
      const board = departuresBoard(data, t);
      if (!board.any) { setHtml(root, '<p class="empty">No trips home are in the plan.</p>'); return; }
      const tiles = HOME_TILES.map(([status, label]) => {
        const n = board.rows.filter((r) => r.status === status).length;
        return `<div class="tile tile-${status}${n ? '' : ' tile-zero'}"><strong>${n}</strong><span>${label}</span></div>`;
      }).join('');
      const groups = board.groups.map((g) => `<section class="grp"><h3 class="grp-head">${esc(g.label)}<span>${g.rows.length}</span></h3><div class="cards">${g.rows.map((r) => {
        if (!r.travel) {
          return `<article class="card arr arr-staying">${avatarButton(r.person, 40)}<div class="arr-body">
            <div class="arr-top"><span class="arr-name">${esc(r.person.fullName)}</span><span class="chip st-staying">${esc(r.label)}</span></div>
            <div class="arr-meta">Staying on in Washington at ${esc(r.hotel?.name ?? 'the hotel')}. No trip home is booked.</div>
          </div></article>`;
        }
        const tr = r.travel;
        const port = r.from.code && tr.mode !== 'train' ? r.from.code : r.from.name;
        const city = r.to.city?.split(',')[0] ?? r.to.name;
        const when = r.delayed
          ? `<span class="arr-eta arr-late">${esc(fmtTime(r.depart, tz))}</span><span class="was"><s>${esc(fmtTime(r.schedDepart, tz))}</s></span><span class="chip chip-alert">${r.wasNumber ? 'Rebooked' : 'Delayed'}, ${esc(durationWords(r.depart - r.schedDepart))} later</span>`
          : `<span class="arr-eta">${esc(fmtTime(r.depart, tz))}</span>`;
        const tight = r.tight && r.status !== 'departed' ? `<span class="chip chip-alert">Tight: ${esc(durationWords(r.margin))} at ${esc(port)}</span>` : '';
        const car = `${esc(r.car?.label ?? 'No car')}${r.car?.driverName ? ` (${esc(r.car.driverName)})` : ''}`;
        const next = r.status === 'departed' ? `Left ${esc(fmtTime(r.depart, tz))}. Arrives ${esc(fmtTime(tr.estArrive ?? tr.schedArrive, r.to.timeZone))} local time`
          : r.status === 'atport' ? `Reached ${esc(port)} at ${esc(fmtTime(r.carArrive, tz))}, ${esc(durationWords(r.margin))} before departure`
            : r.status === 'enroute' ? `${esc(r.car?.label ?? 'Car')} left ${esc(fmtTime(r.carDepart, tz))}, due at ${esc(port)} ${esc(fmtTime(r.carArrive, tz))}`
              : `${r.status === 'scheduled' ? `Checks out ${esc(fmtTime(r.checkedOut, tz))}. ` : ''}${car} picks up ${esc(fmtTime(r.carDepart, tz))} at ${esc(r.hotel?.name ?? 'the hotel')}`;
        return `<article class="card arr arr-${r.status}">
          ${avatarButton(r.person, 40)}
          <div class="arr-body">
            <div class="arr-top"><span class="arr-name">${esc(r.person.fullName)}</span><span class="chip st-${r.status}">${esc(r.label)}</span></div>
            <div class="arr-line"><span class="arr-point">${esc(r.from.code ?? r.from.name)}</span>${when}${tight}</div>
            <div class="arr-meta">${tr.mode === 'train' ? 'Train' : 'Flight'} to ${esc(city)}, ${esc(tr.carrier)} ${esc(tr.number)}${r.wasNumber ? ` (was ${esc(r.wasNumber)})` : ''}</div>
            <div class="arr-meta">${next}</div>
          </div>
        </article>`;
      }).join('')}</div></section>`).join('');
      setHtml(root, `<div class="tiles">${tiles}</div>${groups}`);
    },
  };
}

// ---------- Exceptions ----------
function exceptionCard(x, state) {
  const faces = x.people.map((id) => state.person.get(id)).filter(Boolean).map((p) => avatarButton(p, 26)).join('');
  return `<article class="card exc exc-s${x.severity} exc-${x.phase}">
    <div class="exc-top"><span class="chip exc-chip">${esc(x.label)}</span>${x.escalated ? '<span class="chip chip-alert">Misses an event</span>' : ''}</div>
    <h3 class="exc-title">${esc(x.title)}</h3>
    <p class="exc-detail">${esc(x.detail)}</p>
    <div class="faces">${faces}</div>
  </article>`;
}

export function createExceptions(ctx) {
  let root;
  return {
    id: 'exceptions', label: 'Exceptions',
    count: (t) => exceptionsAt(ctx.data(), t).filter((x) => x.phase === 'open').length,
    mount(el) { root = el; },
    render(t) {
      const data = ctx.data();
      const state = stateAt(data, t);
      const all = exceptionsAt(data, t);
      const open = all.filter((x) => x.phase === 'open');
      const past = all.filter((x) => x.phase === 'past');
      const openHtml = open.length ? `<div class="cards">${open.map((x) => exceptionCard(x, state)).join('')}</div>` : '<p class="empty">Nothing needs attention right now.</p>';
      const pastHtml = past.length ? `<details class="earlier"><summary>Earlier, no longer actionable (${past.length})</summary><div class="cards">${past.map((x) => exceptionCard(x, state)).join('')}</div></details>` : '';
      // Keep the "Earlier" section open or closed as the viewer left it.
      const wasOpen = root.querySelector('.earlier')?.open ?? false;
      if (setHtml(root, `<p class="lead">${open.length} open, most urgent first.</p>${openHtml}${pastHtml}`) && wasOpen) root.querySelector('.earlier')?.setAttribute('open', '');
    },
  };
}

// ---------- Change log ----------
export function createChangeLog(ctx) {
  let root;
  return {
    id: 'changes', label: 'Change log',
    mount(el) { root = el; },
    render(t) {
      const data = ctx.data();
      const tz = data.config.eventTz;
      const log = changeLog(data, t);
      const rows = log.map((c) => `<li class="card log">
        <div class="log-top"><span class="log-when">${esc(fmtDay(c.at, tz))}, ${esc(fmtTime(c.at, tz))}</span><span class="log-who">${esc(c.author ?? '')}</span></div>
        <div class="log-what"><strong>${esc(c.subject)}</strong>, ${esc(c.field)}: <s>${esc(c.from)}</s> to <b>${esc(c.to)}</b></div>
        ${c.message ? `<p class="log-msg">${esc(c.message)}</p>` : ''}
        <span class="chip ${c.audience === 'host' ? '' : 'chip-role'}">${c.audience === 'host' ? 'Host only' : 'Shown to attendees'}</span>
      </li>`).join('');
      setHtml(root, log.length ? `<p class="lead">${log.length} ${log.length === 1 ? 'change' : 'changes'} so far, newest first.</p><ul class="cards loglist">${rows}</ul>` : '<p class="empty">No changes yet. The plan is as first published.</p>');
    },
  };
}
