// The map: one real Leaflet map, fixed on the destination city. People who are
// not in the frame yet wait as badges on the map edge, at the compass bearing
// they are coming from, and travel in during the last minutes of a leg. On the
// way home the same happens in reverse: out to the edge, then gone.
// Everything drawn here comes from positionsAt(data, t); the page never asks
// the browser for a device location.
import { positionsAt, cityFrame } from './model.js';
import { fmtTime } from './time.js';
import { ICON } from './icons.js';

const MERGE_PX = 30; // markers closer than this on screen merge into one
const EDGE_GAP = 60; // least distance between two badges along the edge
const INSET = { top: 24, right: 31, bottom: 36, left: 31 }; // where the edge queue sits, in from the map box
const RAD = Math.PI / 180;

const MODE_WORD = { flight: 'flying', train: 'on a train', car: 'in a car' };

export function createMap(el, { reducedMotion = false, onPick = () => {} } = {}) {
  const L = globalThis.L;
  // No zoom buttons: the corners belong to the edge queue. Pinch, double tap,
  // the scroll wheel and the + and - keys still zoom.
  const map = L.map(el, { zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 9, maxZoom: 17, zoomControl: false, worldCopyJump: false });
  // Tiles: OpenStreetMap standard tiles, used within the OSM tile usage policy
  // (attribution visible, browser defaults for caching and Referer, no bulk
  // fetching). The muted look is a CSS filter on the tile layer.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, className: 'tiles',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  const venueLayer = L.layerGroup().addTo(map);
  const peopleLayer = L.layerGroup().addTo(map);
  el.dataset.stage = 'city';

  let data = null;
  let frame = null;
  let lastT = null;
  let focused = false;
  let positions = [];
  const pool = new Map(); // cluster key -> { marker, html }
  const lastEdge = new Map(); // person id -> where their badge last sat on the edge

  function setData(next) {
    data = next;
    frame = cityFrame(data);
    venueLayer.clearLayers(); peopleLayer.clearLayers();
    pool.clear(); lastEdge.clear();
    const shown = data.venues.filter((v) => frame.venueIds.has(v.id));
    // The westernmost labels sit to the left of their dot, so neighbouring
    // names do not run into each other.
    const westEdge = frame.west + (frame.east - frame.west) * 0.15;
    for (const v of shown) {
      const side = v.lng < westEdge ? ' venue-left' : '';
      const icon = L.divIcon({ className: `venue venue-${v.type}${side}`, iconSize: [0, 0], html: `<i></i><b>${escapeHtml(v.code ?? v.name)}</b>` });
      L.marker([v.lat, v.lng], { icon, interactive: false, keyboard: false, zIndexOffset: -1000 }).addTo(venueLayer);
    }
    fit(false);
  }

  // The whole frame, with room around it for venue names and the edge queue.
  function fit(animate) {
    const bounds = L.latLngBounds([frame.south, frame.west], [frame.north, frame.east]);
    const pad = { paddingTopLeft: [96, 58], paddingBottomRight: [112, 64] };
    if (animate && !reducedMotion) map.flyToBounds(bounds, { ...pad, duration: 1.2 });
    else map.fitBounds(bounds, { ...pad, animate: false });
  }

  // ---------- edge geometry, in screen pixels ----------
  function edgeBox() {
    const size = map.getSize();
    const box = { l: INSET.left, t: INSET.top, r: size.x - INSET.right, b: size.y - INSET.bottom };
    const c = map.latLngToContainerPoint([frame.center.lat, frame.center.lng]);
    // Bearings are measured from the city centre; if the user has panned it out
    // of view, measure from the middle of the box instead.
    const seen = c.x > box.l + 20 && c.x < box.r - 20 && c.y > box.t + 20 && c.y < box.b - 20;
    box.o = seen ? { x: c.x, y: c.y } : { x: (box.l + box.r) / 2, y: (box.t + box.b) / 2 };
    box.w = box.r - box.l; box.h = box.b - box.t;
    return box;
  }

  // Where a ray from the centre at a compass bearing meets the box.
  function edgePoint(box, bearingDeg) {
    const dx = Math.sin(bearingDeg * RAD);
    const dy = -Math.cos(bearingDeg * RAD);
    let k = Infinity;
    if (dx > 1e-9) k = Math.min(k, (box.r - box.o.x) / dx);
    if (dx < -1e-9) k = Math.min(k, (box.l - box.o.x) / dx);
    if (dy > 1e-9) k = Math.min(k, (box.b - box.o.y) / dy);
    if (dy < -1e-9) k = Math.min(k, (box.t - box.o.y) / dy);
    return { x: box.o.x + dx * k, y: box.o.y + dy * k };
  }

  // Distance clockwise around the box from its top left corner, and back.
  function toS(box, p) {
    if (Math.abs(p.y - box.t) < 0.5) return p.x - box.l;
    if (Math.abs(p.x - box.r) < 0.5) return box.w + (p.y - box.t);
    if (Math.abs(p.y - box.b) < 0.5) return box.w + box.h + (box.r - p.x);
    return 2 * box.w + box.h + (box.b - p.y);
  }
  function fromS(box, s) {
    const total = 2 * (box.w + box.h);
    const v = ((s % total) + total) % total;
    if (v < box.w) return { x: box.l + v, y: box.t, side: 'top' };
    if (v < box.w + box.h) return { x: box.r, y: box.t + (v - box.w), side: 'right' };
    if (v < 2 * box.w + box.h) return { x: box.r - (v - box.w - box.h), y: box.b, side: 'bottom' };
    return { x: box.l, y: box.b - (v - 2 * box.w - box.h), side: 'left' };
  }

  // Move badges apart along the edge so none overlap, each as little as
  // possible and without changing their order (pool adjacent violators).
  function spread(box, items) {
    const n = items.length;
    if (n < 2) return;
    const total = 2 * (box.w + box.h);
    const gap = Math.min(EDGE_GAP, total / n);
    items.sort((p, q) => p.s - q.s);
    // Start the line just after the widest empty stretch, so the wrap-around
    // from the end of the edge back to its start never matters.
    let cut = 0;
    let widest = -1;
    for (let i = 0; i < n; i++) {
      const d = (((items[(i + 1) % n].s - items[i].s) % total) + total) % total;
      if (d > widest) { widest = d; cut = (i + 1) % n; }
    }
    const line = items.slice(cut).concat(items.slice(0, cut));
    const base = line[0].s;
    const blocks = [];
    line.forEach((it, i) => {
      const want = ((((it.s - base) % total) + total) % total) - i * gap;
      blocks.push({ sum: want, count: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].count > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].count) {
        const last = blocks.pop();
        blocks[blocks.length - 1].sum += last.sum;
        blocks[blocks.length - 1].count += last.count;
      }
    });
    let i = 0;
    for (const blk of blocks) for (let k = 0; k < blk.count; k++, i++) line[i].s = base + blk.sum / blk.count + i * gap;
  }

  function drawPeople() {
    if (!data || !positions.length) return;
    const box = edgeBox();
    const tz = data.config.eventTz;
    const clusters = [];

    // 1. The edge queue: one badge per leg (people sharing a car wait together).
    const queue = new Map();
    for (const p of positions) {
      if (!p.edge || p.gone) continue;
      const key = p.group ?? p.personId;
      const c = queue.get(key) ?? { edge: true, members: [], s: toS(box, edgePoint(box, p.bearing)) };
      c.members.push(p);
      queue.set(key, c);
    }
    const waiting = [...queue.values()];
    spread(box, waiting);
    for (const c of waiting) {
      const at = fromS(box, c.s);
      Object.assign(c, at);
      c.heading = Math.atan2(box.o.x - at.x, -(box.o.y - at.y)) / RAD; // towards the city
      if (c.members[0].outbound) c.heading += 180; // waiting to leave: nose pointing away
      for (const m of c.members) lastEdge.set(m.personId, at);
      clusters.push(c);
    }

    // 2. Everyone in the frame, including those on their way in from the edge.
    for (const p of positions) {
      if (p.edge || p.gone) continue;
      let pt = map.latLngToContainerPoint([p.lat, p.lng]);
      let heading = null;
      if (p.enter) {
        const raw = edgePoint(box, p.enter.bearing);
        const kept = lastEdge.get(p.personId);
        const from = kept && Math.hypot(kept.x - raw.x, kept.y - raw.y) < 2 * EDGE_GAP ? kept : raw;
        heading = Math.atan2(pt.x - from.x, -(pt.y - from.y)) / RAD;
        pt = { x: from.x + (pt.x - from.x) * p.enter.p, y: from.y + (pt.y - from.y) * p.enter.p };
      } else if (p.exit) {
        // The same in reverse: from the venue out to the edge.
        const to = edgePoint(box, p.exit.bearing);
        heading = Math.atan2(to.x - pt.x, -(to.y - pt.y)) / RAD;
        pt = { x: pt.x + (to.x - pt.x) * p.exit.p, y: pt.y + (to.y - pt.y) * p.exit.p };
        lastEdge.delete(p.personId);
      } else lastEdge.delete(p.personId);
      const near = clusters.find((c) => !c.edge && c.moving === p.moving && Math.hypot(c.x - pt.x, c.y - pt.y) < MERGE_PX);
      if (near) {
        near.members.push(p);
        near.x += (pt.x - near.x) / near.members.length;
        near.y += (pt.y - near.y) / near.members.length;
      } else clusters.push({ edge: false, x: pt.x, y: pt.y, moving: p.moving, heading, members: [p] });
    }

    // 3. One marker per cluster, reused from frame to frame.
    const live = new Set();
    for (const c of clusters) {
      const key = (c.edge ? 'e:' : 'm:') + c.members.map((m) => m.personId).join('+');
      live.add(key);
      const people = c.members.map((m) => data.people.find((x) => x.id === m.personId));
      const html = markerHtml(people, c, tz);
      const latlng = map.containerPointToLatLng([c.x, c.y]);
      let entry = pool.get(key);
      if (!entry) {
        const names = people.map((x) => x.fullName).join(', ');
        const marker = L.marker(latlng, { icon: iconOf(html), title: names, alt: names, keyboard: true, riseOnHover: true, zIndexOffset: (c.edge ? 0 : 400) + people.length * 10 }).addTo(peopleLayer);
        marker.on('click', () => onPick(people.map((x) => x.id)));
        entry = { marker, html };
        pool.set(key, entry);
      } else {
        entry.marker.setLatLng(latlng);
        if (entry.html !== html) { entry.html = html; entry.marker.setIcon(iconOf(html)); }
      }
    }
    for (const [key, entry] of pool) if (!live.has(key)) { peopleLayer.removeLayer(entry.marker); pool.delete(key); }
  }

  const iconOf = (html) => L.divIcon({ className: 'who', iconSize: [0, 0], html });

  function markerHtml(people, c, tz) {
    const first = c.members[0];
    const img = (p) => `<img src="avatars/${escapeHtml(p.avatar ?? '')}" alt="" width="36" height="36">`;
    const sameMode = c.members.every((m) => (m.mode ?? m.nextMode) === (first.mode ?? first.nextMode));
    const mode = c.edge ? first.nextMode : first.moving && sameMode ? first.mode : null;
    const spin = mode === 'flight' && c.heading !== null ? ` style="transform:rotate(${Math.round(c.heading / 5) * 5}deg)"` : '';
    const chip = mode && ICON[mode] ? `<span class="mode" title="${MODE_WORD[mode]}"><svg viewBox="0 0 24 24" aria-hidden="true"${spin}>${ICON[mode]}</svg></span>` : '';
    const faces = people.length === 1 ? img(people[0]) : people.slice(0, 3).map(img).join('') + `<strong>${people.length}</strong>`;
    const group = people.length === 1 ? '' : ' pin-group';
    if (c.edge) {
      const idle = !first.moving && !first.outbound && first.nextMode !== 'car' ? ' pin-idle' : '';
      const late = first.late ? ' pin-late' : '';
      const eta = first.eta ? `<em>${escapeHtml(fmtTime(first.eta, tz))}</em>` : '';
      return `<span class="pin pin-edge pin-${c.side}${group}${idle}${late}" data-mode="${mode ?? ''}"><span class="pin-faces">${faces}${chip}</span>${eta}</span>`;
    }
    const name = people.length === 1 ? `<em>${escapeHtml(people[0].preferredName)}</em>` : '';
    return `<span class="pin${group}"${mode ? ` data-mode="${mode}"` : ''}><span class="pin-faces">${faces}${chip}</span>${name}</span>`;
  }

  function render(t) {
    if (!data) return;
    lastT = t;
    positions = positionsAt(data, t);
    drawPeople();
  }

  // Badges are placed in screen pixels, so they are redrawn whenever the map moves.
  map.on('move zoomend', () => { if (lastT !== null) drawPeople(); });

  return {
    setData, render,
    // Tapping an event focuses the map on its venue until playback resumes.
    focusVenue(venueId) {
      const v = data.venues.find((x) => x.id === venueId);
      if (!v) return;
      focused = true;
      if (reducedMotion) map.setView([v.lat, v.lng], 15, { animate: false });
      else map.flyTo([v.lat, v.lng], 15, { duration: 1.2 });
    },
    clearFocus() { if (focused) { focused = false; fit(true); } },
    // Call after the map box changes size; refits the frame.
    resize() {
      map.invalidateSize({ animate: false });
      if (!focused && data) { fit(false); if (lastT !== null) drawPeople(); }
    },
  };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
