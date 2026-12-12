// Captures every screen of the demo at phone width (390 px) into
// docs/screenshots, by driving the installed Chrome in headless mode.
// Run from the project folder:  node tools/screenshots.mjs
// It starts its own copy of the local server on a spare port and stops it at
// the end. No dependencies: it talks to Chrome over its debugging WebSocket.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

const CHROME = process.env.CHROME ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 5199;
const DEBUG_PORT = 9333;
const BASE = `http://localhost:${PORT}/`;
const OUT = join(ROOT, 'docs', 'screenshots');
const PHONE = { width: 390, height: 844 };

// name, address after the base, options. "full" captures the whole page.
const SHOTS = [
  ['01-opening-edge-queue', '?t=2027-04-20T03:30&live=0', {}],
  ['01b-arrivals-coming-in', '?t=2027-04-20T13:32&live=0', {}],
  ['02-attendee-staged-moment', '?t=2027-04-20T13:45&live=0&tab=itinerary', { full: true }],
  ['02b-plan-arrival-day', '?t=2027-04-20T13:45&live=0', { full: true }],
  ['02c-plan-day-two', '?t=2027-04-21T11:00&live=0', { full: true }],
  ['03-attendee-change-banner-and-updated-event', '?t=2027-04-20T16:05&live=0&tab=itinerary', { full: true }],
  ['04-attendee-day-two', '?t=2027-04-21T16:00&live=0&tab=itinerary', { full: true }],
  ['05-attendee-people', '?t=2027-04-20T13:45&live=0&tab=people', { full: true }],
  ['06-person-card-dual-times', '?t=2027-04-20T16:05&live=0&person=p-sayuri', {}],
  ['07-common-ground', '?t=2027-04-21T09:00&live=0&tab=common', { full: true, run: "document.querySelectorAll('[data-prompt]')[1].click()" }],
  ['08-host-arrivals', '?t=2027-04-20T13:45&live=0#host', { full: true }],
  ['09-host-exceptions', '?t=2027-04-20T13:45&live=0&tab=exceptions#host', { full: true, run: "document.querySelector('.earlier')?.setAttribute('open','')" }],
  ['10-host-change-log', '?t=2027-04-20T16:15&live=0&tab=changes#host', { full: true }],
  ['11-city-evening-reception', '?t=2027-04-20T18:30&live=0', {}],
  ['14-map-thursday-night-leaving', '?t=2027-04-22T21:12&live=0', {}],
  ['15-map-friday-morning-leaving', '?t=2027-04-23T08:38&live=0', {}],
  ['16-plan-friday-after-rebooking', '?t=2027-04-23T07:00&live=0', { full: true }],
  ['17-host-departures-thursday-night', '?t=2027-04-22T21:15&live=0&tab=departures#host', { full: true }],
  ['18-host-departures-friday-rebooked', '?t=2027-04-23T08:40&live=0&tab=departures#host', { full: true }],
  ['19-host-exceptions-friday', '?t=2027-04-23T06:55&live=0&tab=exceptions#host', { full: true }],
  ['20-person-card-trip-home', '?t=2027-04-23T06:55&live=0&person=p-isadora', { run: "document.querySelector('#sheet').scrollTop = 99999" }],
  ['12-desktop-attendee', '?t=2027-04-20T13:45&live=0', { width: 1280, height: 800 }],
  ['13-desktop-host', '?t=2027-04-20T13:45&live=0&tab=exceptions#host', { width: 1280, height: 800 }],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  mkdirSync(OUT, { recursive: true });
  const profile = mkdtempSync(join(tmpdir(), 'offsite-shots-'));
  const server = spawn(process.execPath, [join(ROOT, 'tools', 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--hide-scrollbars', '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(250);
      try { target = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* Chrome still starting */ }
    }
    if (!target) throw new Error('Chrome did not start');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let nextId = 0;
    const waiting = new Map();
    const problems = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
      if (msg.method === 'Runtime.exceptionThrown') problems.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') problems.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      waiting.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
    await send('Page.enable');
    await send('Runtime.enable');

    for (const [name, path, opt] of SHOTS) {
      const width = opt.width ?? PHONE.width;
      const height = opt.height ?? PHONE.height;
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url: BASE + path });
      for (let i = 0; i < 60; i++) { if (await evaluate("document.body?.dataset.ready === 'yes'")) break; await sleep(100); }
      if (opt.run) await evaluate(opt.run);
      await sleep(2600); // let map tiles and the camera settle
      const overflow = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
      let clip;
      if (opt.full) {
        const pageHeight = await evaluate('document.documentElement.scrollHeight');
        clip = { x: 0, y: 0, width, height: pageHeight, scale: 1 };
      }
      const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: Boolean(opt.full), ...(clip ? { clip } : {}) });
      writeFileSync(join(OUT, `${name}.jpg`), Buffer.from(shot.data, 'base64'));
      console.log(`${name}.jpg  ${width} px wide${overflow > 0 ? `  WARNING: page is ${overflow} px wider than the screen` : ''}`);
    }
    // Behaviour checks that a still image cannot show.
    const clock = "document.querySelector('#clock-day').textContent + ' ' + document.querySelector('#clock-time').textContent";
    await send('Emulation.setDeviceMetricsOverride', { ...PHONE, deviceScaleFactor: 2, mobile: true });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${BASE}?live=0` });
    await sleep(3000);
    const early = await evaluate(clock);
    const earlyStage = await evaluate("document.querySelector('#map').dataset.stage");
    await sleep(19000);
    console.log(`Opening: at 3 s the clock read "${early}" (${earlyStage} view); at 22 s it read "${await evaluate(clock)}", playing=${await evaluate("document.querySelector('#play').getAttribute('aria-pressed')")}, ${await evaluate("document.querySelector('#map').dataset.stage")} view.`);
    const follow = await evaluate("(() => { const s = document.querySelector('.stage').getBoundingClientRect(); const n = document.querySelector('.pl-now, .pl-upnext'); const r = n?.getBoundingClientRect(); return n ? n.querySelector('.ev-title').textContent + ' sits ' + Math.round(r.top - s.bottom) + ' px below the map, screen is ' + innerHeight + ' px tall' : 'no current step found'; })()");
    console.log(`Plan follow: after the opening, "${follow}".`);
    const parked = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    writeFileSync(join(OUT, '02a-opening-parked-plan-in-view.jpg'), Buffer.from(parked.data, 'base64'));
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${BASE}?live=0` });
    await sleep(2500);
    console.log(`Reduce motion: at 2.5 s the clock read "${await evaluate(clock)}", playing=${await evaluate("document.querySelector('#play').getAttribute('aria-pressed')")}.`);
    await send('Emulation.setEmulatedMedia', { features: [] });
    console.log(problems.length ? `Console problems:\n${problems.join('\n')}` : 'No console errors on any screen.');
    ws.close();
  } finally {
    chrome.kill();
    server.kill();
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold the folder; it is in the temp directory */ }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
