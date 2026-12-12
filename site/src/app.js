// Entry point. One time value drives everything: Play, the scrubber and
// jump-to-event all end in render(t).
import { loadOffsite } from './source.js';
import { buildTimeline } from './playback.js';
import { createMap } from './map.js';
import { zonedToEpoch, fmtTime, fmtDay } from './time.js';
import { setText, setHtml, esc } from './dom.js';
import { createItinerary, createPeople, createNotice, personCardHtml, peopleListHtml } from './attendee.js';
import { addToCalendarButton } from './calendar.js';
import { createArrivals, createDepartures, createExceptions, createChangeLog } from './host.js';
import { createCommonGround } from './common-ground.js';
import { createPlan } from './plan.js';

const $ = (sel) => document.querySelector(sel);
const params = new URLSearchParams(location.search);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const app = {
  data: null, timeline: null, map: null,
  t: 0, playing: false, speed: 1, stopAt: null,
  view: 'attendee', tab: { attendee: 'plan', host: null },
  tabs: { attendee: [], host: [] },
  sheet: null, // what the bottom sheet shows: { kind: 'person', id } or { kind: 'people', ids }
  extras: [],  // parts outside the tab panel that redraw on every render
};

// What the views are allowed to reach.
const ctx = {
  data: () => app.data,
  view: () => app.view,
  now: () => app.t,
  playing: () => app.playing,
  reducedMotion,
  seek: (t, opts) => seek(t, opts),
  focusVenue: (id) => { if (app.playing) setPlaying(false); app.map.focusVenue(id); $('.stage').scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' }); },
  openPerson: (id) => openSheet({ kind: 'person', id }),
  rerender: () => render(app.t),
  personActions: [], // filled by later modules, for example Add to calendar
};

function activeTab() {
  const list = app.tabs[app.view];
  return list.find((x) => x.id === app.tab[app.view]) ?? list[0] ?? null;
}

function render(t) {
  app.t = t;
  const tz = app.data.config.eventTz;
  app.map.render(t);
  setText($('#clock-day'), fmtDay(t, tz));
  setText($('#clock-time'), fmtTime(t, tz));
  const bar = String(Math.round(app.timeline.toBar(t) * 1000));
  if ($('#scrub').value !== bar) $('#scrub').value = bar;
  drawTabs(t);
  activeTab()?.render(t);
  for (const part of app.extras) part.render(t);
  drawSheet(t);
}

function drawTabs(t) {
  const current = activeTab();
  setHtml($('#tabs'), app.tabs[app.view].map((tab) => {
    const n = tab.count?.(t) ?? 0;
    return `<button type="button" role="tab" data-tab="${tab.id}" aria-selected="${tab === current}">${esc(tab.label)}${n ? `<span class="count">${n}</span>` : ''}</button>`;
  }).join(''));
  for (const tab of [...app.tabs.attendee, ...app.tabs.host]) tab.el.hidden = tab !== current;
}

function addTab(view, tab) {
  tab.el = document.createElement('div');
  tab.el.className = `tab-body tab-${tab.id}`;
  tab.el.hidden = true;
  $('#panel').appendChild(tab.el);
  tab.mount(tab.el);
  app.tabs[view].push(tab);
}

function setView(view) {
  app.view = view === 'host' ? 'host' : 'attendee';
  document.body.dataset.view = app.view;
  for (const b of document.querySelectorAll('.views button')) b.setAttribute('aria-pressed', String(b.dataset.view === app.view));
  const hash = app.view === 'host' ? '#host' : '';
  if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
  if (app.data) { app.map.resize(); render(app.t); }
}

function seek(t, { keepFocus = false } = {}) {
  if (!keepFocus) app.map.clearFocus();
  render(Math.min(app.timeline.end, Math.max(app.timeline.start, t)));
}

function setPlaying(on) {
  app.playing = on;
  $('#play').setAttribute('aria-pressed', String(on));
  $('#play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  if (!on) return;
  app.map.clearFocus();
  if (app.t >= app.timeline.end) render(app.timeline.start);
  let last = performance.now();
  const tick = (now) => {
    if (!app.playing) return;
    const du = ((now - last) / (app.data.config.playSeconds * 1000)) * app.speed;
    last = now;
    let next = app.timeline.toTime(app.timeline.toBar(app.t) + du);
    if (app.stopAt !== null && next >= app.stopAt) { next = app.stopAt; app.stopAt = null; setPlaying(false); }
    if (next >= app.timeline.end) { next = app.timeline.end; setPlaying(false); }
    render(next);
    if (app.playing) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- bottom sheet (person card, list of people at one marker) ----------
function openSheet(what) {
  app.sheet = what;
  const sheet = $('#sheet');
  drawSheet(app.t);
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}

function drawSheet(t) {
  if (!app.sheet) return;
  const sheet = $('#sheet');
  const html = app.sheet.kind === 'person' ? personCardHtml(app.data, app.sheet.id, t) : peopleListHtml(app.data, app.sheet.ids, t);
  if (setHtml(sheet, html) && app.sheet.kind === 'person') {
    const slot = sheet.querySelector('[data-actions]');
    for (const make of ctx.personActions) slot?.appendChild(make(app.sheet.id));
  }
}

function wire() {
  $('#play').addEventListener('click', () => { app.stopAt = null; setPlaying(!app.playing); });
  $('#scrub').addEventListener('input', (e) => { app.stopAt = null; if (app.playing) setPlaying(false); seek(app.timeline.toTime(Number(e.target.value) / 1000)); });
  const speeds = [1, 2, 0.5];
  $('#speed').addEventListener('click', () => {
    app.speed = speeds[(speeds.indexOf(app.speed) + 1) % speeds.length];
    setText($('#speed'), `${app.speed}x`);
    $('#speed').setAttribute('aria-label', `Playback speed ${app.speed}x`);
  });
  document.querySelector('.views').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
  addEventListener('hashchange', () => setView(location.hash === '#host' ? 'host' : 'attendee'));
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { app.tab[app.view] = b.dataset.tab; render(app.t); } });
  // Any face or person row anywhere opens that person's card.
  document.addEventListener('click', (e) => {
    const who = e.target.closest('[data-person]');
    if (who) { e.preventDefault(); openSheet({ kind: 'person', id: who.dataset.person }); }
  });
  const sheet = $('#sheet');
  sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('[data-close]')) sheet.close(); });
  sheet.addEventListener('close', () => { app.sheet = null; });
}

function useData(data) {
  app.data = data;
  app.timeline = buildTimeline(data);
  app.map.setData(data);
  setText($('#firm'), data.config.firmName);
  setText($('#event'), data.config.eventName);
  document.title = `${data.config.eventName}, ${data.config.firmName} (fictional demo)`;
}

async function start() {
  app.map = createMap($('#map'), { reducedMotion, onPick: (ids) => openSheet(ids.length === 1 ? { kind: 'person', id: ids[0] } : { kind: 'people', ids }) });
  addTab('attendee', createPlan(ctx));
  addTab('attendee', createItinerary(ctx));
  addTab('attendee', createPeople(ctx));
  addTab('attendee', createCommonGround(ctx));
  addTab('host', createArrivals(ctx));
  addTab('host', createDepartures(ctx));
  addTab('host', createExceptions(ctx));
  addTab('host', createChangeLog(ctx));
  app.extras.push(createNotice(ctx, $('#notice')));
  ctx.personActions.push(addToCalendarButton(ctx));
  wire();
  useData(await loadOffsite());
  if (location.hash === '#host' && app.tabs.host.length) app.view = 'host';
  setView(app.view);
  if (params.get('tab')) app.tab[app.view] = params.get('tab');

  const staged = app.data.config.stagedMoment ?? app.timeline.start;
  const asked = params.get('t') ? zonedToEpoch(params.get('t'), app.data.config.eventTz) : NaN;
  if (!Number.isNaN(asked)) seek(asked);
  else if (reducedMotion) seek(staged); // no opening animation
  else { seek(app.timeline.start); app.stopAt = staged; setTimeout(() => setPlaying(true), 600); }
  if (params.get('person')) openSheet({ kind: 'person', id: params.get('person') });
  document.body.dataset.ready = 'yes';

  // Then check the live Sheet in the background. If it cannot be reached the
  // snapshot simply stands.
  if (params.get('live') !== '0') {
    loadOffsite({ source: 'live' }).then((live) => {
      if (live.meta.hash === app.data.meta.hash) return;
      useData(live);
      seek(app.t);
    }).catch(() => {});
  }
}

start().catch((error) => {
  console.error(error);
  $('#fatal').hidden = false;
});

export { app, ctx, addTab };
