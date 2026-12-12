// Renders raw screen footage of the demo as video files, frame by frame, by
// driving the installed Chrome in headless mode and piping frames to ffmpeg.
//
//   node tools/capture-video.mjs            every clip and still
//   node tools/capture-video.mjs stills     the stills only (quick, look at these first)
//   node tools/capture-video.mjs phone      only clips whose name contains "phone"
//
// Output goes to video-raw/ (ignored by git: media is never committed).
//
// How it stays smooth: the page's clock and its animation-frame queue are
// replaced before the site loads. Each video frame advances that clock by
// exactly 1/30 s, runs the queued frame callbacks, and takes a screenshot. The
// site's own play loop does the rest, so the footage is the real playback at
// its real speed, however long each screenshot takes.
//
// It reads the bundled snapshot (live=0), never the live Sheet, so the footage
// is repeatable. Needs ffmpeg on PATH.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

const CHROME = process.env.CHROME ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 5198;
const DEBUG_PORT = 9334;
const BASE = `http://localhost:${PORT}/`;
const OUT = join(ROOT, 'video-raw');
const FPS = 30;

// Output is width x scale by height x scale pixels.
const PHONE = { width: 390, height: 844, scale: 2, mobile: true };       // 780 x 1688
const DESKTOP = { width: 1280, height: 720, scale: 1.5, mobile: false }; // 1920 x 1080

const click = (selector) => `document.querySelector(${JSON.stringify(selector)}).click()`;
const PLAY = click('#play');

// A clip is a list of steps:
//   ['untilPaused']   record until playback stops by itself
//   ['hold', n]       record n frames
//   ['run', js]       run a line of script in the page (not a frame)
const CLIPS = [
  ['01-phone-attendee-full-playback', PHONE, '?live=0', [
    ['untilPaused'], ['hold', 45], ['run', PLAY], ['untilPaused'], ['hold', 60]]],
  ['02-desktop-attendee-full-playback', DESKTOP, '?live=0', [
    ['untilPaused'], ['hold', 45], ['run', PLAY], ['untilPaused'], ['hold', 60]]],
  ['03-desktop-host-arrival-day', DESKTOP, '?live=0#host', [
    ['untilPaused'], ['hold', 60],
    ['run', click('[data-tab="exceptions"]')], ['hold', 120],
    ['run', click('[data-tab="changes"]')], ['hold', 90]]],
  ['04-phone-host-arrival-day', PHONE, '?live=0#host', [
    ['untilPaused'], ['hold', 60],
    ['run', click('[data-tab="exceptions"]')], ['hold', 120]]],
  ['05-desktop-host-friday-departures', DESKTOP, '?live=0&t=2027-04-23T06:20&tab=departures#host', [
    ['hold', 30], ['run', PLAY], ['untilPaused'], ['hold', 60]]],
  ['06-phone-attendee-friday-leaving', PHONE, '?live=0&t=2027-04-23T06:20', [
    ['hold', 30], ['run', PLAY], ['untilPaused'], ['hold', 60]]],
];

// Clips recorded with the page held at the top
// (see PIN_PAGE below) so the header, the tabs and the "Fictional demo" banner stay in frame.
CLIPS.push(
  ['02b-desktop-attendee-full-playback-pinned', DESKTOP, '?live=0', [
    ['untilPaused'], ['hold', 45], ['run', PLAY], ['untilPaused'], ['hold', 60]], { pin: true }],
  ['02c-desktop-attendee-friday-pinned', DESKTOP, '?live=0&t=2027-04-23T06:20', [
    ['hold', 30], ['run', PLAY], ['untilPaused'], ['hold', 60]], { pin: true }],
);

// name, size, address
const STILLS = [
  ['s01-phone-opening', PHONE, '?live=0&t=2027-04-20T03:30'],
  ['s02-phone-plan-staged-moment', PHONE, '?live=0&t=2027-04-20T13:45'],
  ['s03-phone-person-card', PHONE, '?live=0&t=2027-04-20T16:05&person=p-sayuri'],
  ['s04-phone-updated-event', PHONE, '?live=0&t=2027-04-20T16:05&tab=itinerary'],
  ['s05-phone-host-exceptions', PHONE, '?live=0&t=2027-04-20T13:45&tab=exceptions#host'],
  ['s06-desktop-attendee-staged-moment', DESKTOP, '?live=0&t=2027-04-20T13:45'],
  ['s07-desktop-host-arrivals', DESKTOP, '?live=0&t=2027-04-20T13:45#host'],
  ['s08-desktop-host-exceptions', DESKTOP, '?live=0&t=2027-04-20T13:45&tab=exceptions#host'],
  ['s09-desktop-host-change-log', DESKTOP, '?live=0&t=2027-04-20T16:15&tab=changes#host'],
  ['s10-desktop-host-departures-rebooked', DESKTOP, '?live=0&t=2027-04-23T08:40&tab=departures#host'],
  ['s11-desktop-evening-reception', DESKTOP, '?live=0&t=2027-04-20T18:30'],
];

// Runs in the page before any of the site's code.
const FAKE_CLOCK = `(() => {
  let now = 0, id = 0;
  const queue = [];
  performance.now = () => now;
  window.requestAnimationFrame = (cb) => { queue.push([++id, cb]); return id; };
  window.cancelAnimationFrame = (n) => { const i = queue.findIndex((x) => x[0] === n); if (i >= 0) queue.splice(i, 1); };
  window.__capture = { step(ms) { now += ms; for (const [, cb] of queue.splice(0)) { try { cb(now); } catch (e) { console.error(e); } } } };
})();`;

// For footage only. On the real site at desktop width the whole page scrolls to
// follow the Plan, which carries the header out of view. This holds the page
// still and scrolls the right-hand panel inside its own box, easing towards
// each new position one video frame at a time. It changes nothing in site/.
const PIN_PAGE = `(() => {
  const panel = document.querySelector('.panel');
  const tabs = document.querySelector('#tabs');
  scrollTo(0, 0);
  const top = panel.getBoundingClientRect().top;
  // The colour actually behind the panel: the first ancestor that paints one.
  let paper = 'rgb(255, 255, 255)';
  for (let el = panel; el; el = el.parentElement) {
    const c = getComputedStyle(el).backgroundColor;
    if (c && c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)') { paper = c; break; }
  }
  const style = document.createElement('style');
  style.textContent = 'html, body { height: 100vh; overflow: hidden; }'
    + ' .panel { height: ' + (innerHeight - top) + 'px; min-height: 0; overflow-y: auto; scrollbar-width: none; }'
    + ' #tabs { position: sticky; top: 0; z-index: 5; background: ' + paper + '; padding-bottom: 10px;'
    + ' box-shadow: 0 -40px 0 0 ' + paper + ', 0 6px 6px -6px rgba(0, 0, 0, 0.18); }';
  document.head.appendChild(style);
  let target = 0;
  // The site asks to bring a step to 12 px below the top of the window; aim it just under the tabs.
  window.scrollBy = (opt) => {
    const max = panel.scrollHeight - panel.clientHeight;
    const move = (opt && opt.top ? opt.top : 0) + 12 - (top + tabs.offsetHeight + 12);
    target = Math.max(0, Math.min(max, panel.scrollTop + move));
  };
  const ease = () => {
    const gap = target - panel.scrollTop;
    panel.scrollTop = Math.abs(gap) < 1 ? target : panel.scrollTop + gap * 0.16;
    requestAnimationFrame(ease);
  };
  requestAnimationFrame(ease);
})();`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const filter = process.argv[2] ?? '';
  mkdirSync(OUT, { recursive: true });
  const profile = mkdtempSync(join(tmpdir(), 'offsite-video-'));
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
    const clock = await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_CLOCK });

    // Opens a page and waits, with the fake clock standing still, until the map has drawn.
    const open = async (size, path) => {
      await send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: size.scale, mobile: size.mobile });
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url: BASE + path });
      for (let i = 0; i < 80; i++) { if (await evaluate("document.body?.dataset.ready === 'yes'")) break; await sleep(100); }
      for (let i = 0; i < 30; i++) { await evaluate('window.__capture.step(0)'); await sleep(100); } // tiles load and fade in
    };
    const shot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'jpeg', quality: 95 })).data, 'base64');
    const playing = () => evaluate("document.querySelector('#play').getAttribute('aria-pressed') === 'true'");

    for (const [name, size, path] of STILLS) {
      if (filter && filter !== 'stills' && !name.includes(filter)) continue;
      await open(size, path);
      writeFileSync(join(OUT, `${name}.jpg`), await shot());
      console.log(`${name}.jpg`);
    }

    for (const [name, size, path, steps, options] of CLIPS) {
      if (filter === 'stills' || (filter && !name.includes(filter))) continue;
      const started = Date.now();
      await open(size, path);
      if (options?.pin) await evaluate(PIN_PAGE);
      const file = join(OUT, `${name}.mp4`);
      const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file], { stdio: ['pipe', 'inherit', 'inherit'] });
      const done = new Promise((resolve, reject) => { ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`)))); ffmpeg.on('error', reject); });
      let frames = 0;
      const frame = async () => {
        await evaluate(`window.__capture.step(${1000 / FPS})`);
        const jpeg = await shot();
        if (!ffmpeg.stdin.write(jpeg)) await new Promise((r) => ffmpeg.stdin.once('drain', r));
        frames++;
      };
      for (const [kind, arg] of steps) {
        if (kind === 'run') await evaluate(arg);
        else if (kind === 'hold') for (let i = 0; i < arg; i++) await frame();
        else if (kind === 'untilPaused') {
          // The opening starts itself 0.6 s after load, on a real timer.
          for (let i = 0; i < 30 && !(await playing()); i++) await sleep(100);
          if (!(await playing())) throw new Error(`${name}: playback never started`);
          for (let i = 0; i < FPS * 180 && (await playing()); i++) await frame();
        }
      }
      ffmpeg.stdin.end();
      await done;
      console.log(`${name}.mp4  ${frames} frames, ${(frames / FPS).toFixed(1)} s of footage, ${size.width * size.scale} x ${size.height * size.scale}, took ${Math.round((Date.now() - started) / 1000)} s`);
    }
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: clock.identifier });
    console.log(problems.length ? `Console problems:\n${[...new Set(problems)].join('\n')}` : 'No console errors.');
    ws.close();
  } finally {
    chrome.kill();
    server.kill();
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold the folder; it is in the temp directory */ }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
