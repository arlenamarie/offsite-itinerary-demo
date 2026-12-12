// Draws the 12 illustrated avatars into site/avatars as small SVG files.
// Run from the project folder:  node tools/make-avatars.mjs
// One flat style for everyone: same face geometry, different hair, colours
// and accessories. They are drawings of invented people, not photos.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

const INK = '#2B2A2A';

const PEOPLE = [
  { file: 'isadora', name: 'Isadora Quental', bg: '#F4D9C6', skin: '#D9A47A', hair: '#4A2E20', style: 'long', top: '#1F4E5F', extras: ['earrings'] },
  { file: 'tanvi', name: 'Tanvi Kalyanpur', bg: '#DCE8D5', skin: '#B97F56', hair: '#1F1B1A', style: 'bun', top: '#7A2E3A', extras: ['earrings'] },
  { file: 'makena', name: 'Makena Odhiambo', bg: '#F6E3B4', skin: '#6B4129', hair: '#1F1B1A', style: 'curly', top: '#2E5E4E', extras: [] },
  { file: 'junkai', name: 'Jun Kai Seow', bg: '#D5E3F0', skin: '#E8BE98', hair: '#1F1B1A', style: 'short', top: '#2B3A55', extras: ['glasses'] },
  { file: 'imogen', name: 'Imogen Ashcombe', bg: '#E6DAEE', skin: '#F2D3B8', hair: '#8A4B2B', style: 'bob', top: '#3A3A4A', extras: [] },
  { file: 'theo', name: 'Theo Brannigan', bg: '#D9EAE4', skin: '#EBC4A0', hair: '#6A4630', style: 'sidepart', top: '#34495E', extras: ['beard'] },
  { file: 'delphine', name: 'Delphine Okoro', bg: '#FADADD', skin: '#8D5A3B', hair: '#1F1B1A', style: 'curlylong', top: '#C2572B', extras: ['glasses', 'earrings'] },
  { file: 'sayuri', name: 'Sayuri Minegishi', bg: '#E3EAD0', skin: '#F0CBA8', hair: '#1F1B1A', style: 'bobfringe', top: '#5B4B8A', extras: [] },
  { file: 'callum', name: 'Callum Fairweather', bg: '#D6E6F2', skin: '#F2D3B8', hair: '#B5823C', style: 'short', top: '#2F5D50', extras: ['glasses'] },
  { file: 'dashiell', name: 'Dashiell Varga', bg: '#EFE1CF', skin: '#E3B48E', hair: '#3B2A21', style: 'wavy', top: '#7B3F2E', extras: ['beard'] },
  { file: 'ximena', name: 'Ximena Arroyave', bg: '#FBE5C8', skin: '#C98F63', hair: '#3B2A21', style: 'long', top: '#1E6F70', extras: [] },
  { file: 'rafael', name: 'Rafael Montcalm', bg: '#DDE2F3', skin: '#B57A4F', hair: '#1F1B1A', style: 'cropped', top: '#40507A', extras: [] },
];

function shade(hex, factor) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift) => Math.round(Math.min(255, ((n >> shift) & 255) * factor)).toString(16).padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}
const dots = (points, r, fill) => points.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`).join('');

// Hair that sits behind the head.
const BACK = {
  bob: (c) => `<path fill="${c}" d="M36 50C36 26 50 22 60 22s24 4 24 28l1 20c0 6-7 8-10 4H45c-3 4-10 2-10-4z"/>`,
  bobfringe: (c) => BACK.bob(c),
  long: (c) => `<path fill="${c}" d="M34 50C34 24 50 20 60 20s26 4 26 30c1 20 4 36 0 48H34c-4-12-1-28 0-48z"/>`,
  bun: (c) => `<circle cx="60" cy="19" r="9.5" fill="${c}"/>`,
  curly: (c) => dots([[42, 36], [50, 27], [60, 24], [70, 27], [78, 36], [38, 47], [82, 47]], 10, c),
  curlylong: (c) => dots([[42, 36], [50, 27], [60, 24], [70, 27], [78, 36], [37, 47], [83, 47], [36, 59], [84, 59], [38, 71], [82, 71]], 10.5, c),
};
// Hair that sits over the forehead.
const CENTER_PART = (c) => `<path fill="${c}" d="M40 50C38 30 50 27 60 28c10-1 22 2 20 22-2-10-10-16-20-19-10 3-18 9-20 19z"/>`;
const FRONT = {
  short: (c) => `<path fill="${c}" d="M40 48C38 30 50 27 60 27s22 3 20 21c-4-8-10-11-20-11s-16 3-20 11z"/>`,
  sidepart: (c) => `<path fill="${c}" d="M40 50C36 30 50 26 62 26c12 1 21 7 18 24-2-8-7-12-14-13-8 6-20 4-26 13z"/>`,
  cropped: (c) => `<path fill="${c}" d="M40.5 46C40 32 50 28.5 60 28.5S80 32 79.5 46C76 38 69 34.5 60 34.5S44 38 40.5 46z"/>`,
  wavy: (c) => `<path fill="${c}" d="M39 52C34 30 48 23 60 24c14-1 26 7 21 28-2-8-5-12-11-13-4 4-10 1-14 3-6 2-12 0-17 10z"/>`,
  bobfringe: (c) => `<path fill="${c}" d="M40 50C38 30 50 27 60 27s22 3 20 23c0-6-2-8-20-8s-20 2-20 8z"/>`,
  bob: CENTER_PART,
  long: CENTER_PART,
  bun: CENTER_PART,
  curly: (c) => dots([[45, 36], [52, 31], [60, 29.5], [68, 31], [75, 36]], 6.5, c),
  curlylong: (c) => dots([[45, 36], [52, 31], [60, 29.5], [68, 31], [75, 36]], 6.5, c),
};

function avatar(p) {
  const shadow = shade(p.skin, 0.86);
  const has = (x) => p.extras.includes(x);
  const id = `clip-${p.file}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-labelledby="t-${p.file}">
<title id="t-${p.file}">Illustrated avatar of ${p.name}, a fictional person</title>
<defs><clipPath id="${id}"><circle cx="60" cy="60" r="60"/></clipPath></defs>
<circle cx="60" cy="60" r="60" fill="${p.bg}"/>
<g clip-path="url(#${id})">
${(BACK[p.style] ?? (() => ''))(p.hair)}
<path fill="${p.top}" d="M16 122c0-24 20-32 44-32s44 8 44 32z"/>
<path fill="#F7F4EE" d="M50 90l10 13 10-13q-10 6-20 0z"/>
<path fill="none" stroke="${shade(p.top, 0.72)}" stroke-width="1.6" stroke-linejoin="round" d="M50 90l10 13 10-13"/>
<path fill="${shadow}" d="M53 70v17q7 6 14 0V70z"/>
<ellipse cx="40" cy="55" rx="3.2" ry="4.6" fill="${p.skin}"/><ellipse cx="80" cy="55" rx="3.2" ry="4.6" fill="${p.skin}"/>
<ellipse cx="60" cy="52" rx="20" ry="23" fill="${p.skin}"/>
${has('beard') ? `<path fill="${p.hair}" d="M40.6 57c1 17 11 21.5 19.4 21.5S78.4 74 79.4 57C76 66 70 69 60 69s-16-3-19.4-12z"/>` : ''}
${FRONT[p.style](p.hair)}
<circle cx="52" cy="55" r="2" fill="${INK}"/><circle cx="68" cy="55" r="2" fill="${INK}"/>
<path fill="none" stroke="${p.hair}" stroke-width="1.6" stroke-linecap="round" d="M48 50q4-2.5 8 0M64 50q4-2.5 8 0"/>
<path fill="none" stroke="${shadow}" stroke-width="1.6" stroke-linecap="round" d="M60 57q-2.5 5 .5 6.5"/>
<path fill="none" stroke="${has('beard') ? '#F7F4EE' : '#7A3B2E'}" stroke-width="1.8" stroke-linecap="round" d="M54 66q6 4.5 12 0"/>
${has('glasses') ? `<g fill="none" stroke="${INK}" stroke-width="1.4"><circle cx="52" cy="55" r="6.2"/><circle cx="68" cy="55" r="6.2"/><path d="M58.2 55h3.6M45.8 55l-5-1.5M74.2 55l5-1.5"/></g>` : ''}
${has('earrings') ? dots([[40, 61.5], [80, 61.5]], 1.9, '#E0B040') : ''}
</g>
</svg>
`.replace(/\n+/g, '\n');
}

const outDir = join(ROOT, 'site', 'avatars');
mkdirSync(outDir, { recursive: true });
for (const p of PEOPLE) {
  const svg = avatar(p);
  writeFileSync(join(outDir, `${p.file}.svg`), svg);
  console.log(`${p.file}.svg  ${Buffer.byteLength(svg)} bytes`);
}
