// Builds site/data/snapshot.json from the eight CSV tabs in data/sheet.
// Run from the project folder:  node tools/build-snapshot.mjs
//
// The snapshot holds the tabs exactly as the published Sheet would serve them:
// per tab, the column names and then the rows, every value a string, blank
// cells as "".
// That way the site's data module can push the snapshot and the live Sheet
// through one normalizing path, and "did the Sheet change" is a hash compare.
// There is no timestamp in the file, so rebuilding unchanged data gives an
// identical file.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ROOT, TABS, readAllTabs } from './lib.mjs';

const { tabs, problems } = readAllTabs();
if (problems.length) {
  problems.forEach((p) => console.error(`ERROR    ${p}`));
  console.error('Snapshot not written. Run node tools/validate.mjs for the full picture.');
  process.exit(1);
}

const ordered = Object.fromEntries(TABS.map((name) => [name, tabs[name]]));
const contentHash = createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
const snapshot = {
  meta: {
    source: 'snapshot',
    builtFrom: 'data/sheet/*.csv',
    contentHash,
    rowCounts: Object.fromEntries(TABS.map((name) => [name, tabs[name].length])),
  },
  // Compact form: column names once per tab, then one array per row.
  tabs: Object.fromEntries(TABS.map((name) => {
    const headers = Object.keys(ordered[name][0] ?? {});
    return [name, { headers, rows: ordered[name].map((row) => headers.map((h) => row[h])) }];
  })),
};

const outDir = join(ROOT, 'site', 'data');
mkdirSync(outDir, { recursive: true });
// One line, no indentation: this file is shipped to phones.
const json = `${JSON.stringify(snapshot)}\n`;
writeFileSync(join(outDir, 'snapshot.json'), json);
console.log(`site/data/snapshot.json written: ${Buffer.byteLength(json)} bytes, hash ${contentHash.slice(0, 12)}`);
console.log(Object.entries(snapshot.meta.rowCounts).map(([k, v]) => `${k} ${v}`).join(', '));
