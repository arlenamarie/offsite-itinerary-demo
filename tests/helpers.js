// Shared test setup: loads the real dataset through loadOffsite with a fetch
// that reads from disk, so tests exercise the same path the site uses.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOffsite, SHEET, TABS } from '../site/src/source.js';
import { zonedToEpoch } from '../site/src/time.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ok = (text) => ({ ok: true, status: 200, text: async () => text });

export const diskFetch = async (url) => {
  if (url.endsWith('snapshot.json')) return ok(readFileSync(join(ROOT, 'site', 'data', 'snapshot.json'), 'utf8'));
  const gid = new URL(url).searchParams.get('gid');
  const tab = TABS.find((name) => SHEET.gids[name] === gid);
  if (!tab) return { ok: false, status: 404, text: async () => '' };
  return ok(readFileSync(join(ROOT, 'data', 'sheet', `${tab}.csv`), 'utf8'));
};

export const loadSnapshot = () => loadOffsite({ fetch: diskFetch });
export const loadLive = () => loadOffsite({ fetch: diskFetch, source: 'live' });
// A moment in Washington time, "2027-04-20T13:45".
export const dc = (local) => zonedToEpoch(local, 'America/New_York');
