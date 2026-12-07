// Fiecare text din interfață și din mesaje are traducere în engleză, franceză, italiană, spaniolă și japoneză.
// Un text nou fără traducere apare în română pentru cine a ales altă limbă: testul pică și spune care.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const i18n = require('../src/renderer/i18n');

const ROOT = path.join(__dirname, '..');
const LOCALES = Object.fromEntries(['fr', 'it', 'es', 'ja'].map((l) => [l, require(`../src/renderer/locales/${l}.js`)]));

// la fel în toate limbile: nume proprii, unități, prefixe din jurnal
const NEUTRAL = new Set([
  'TMDB: ', 'torrent: ', 'intro: ', '{} GB', '{} MB', '{} min', '+{}%', '{} · {} s', 'ep.',
  'Chromecast / Google TV: {}', 'DLNA: {}', 'Jellyfin / Plex', 'HDR', 'ro,en', 'http://192.168.1.10:8096',
  '−50 ms', '+50 ms', '0 ms', 'Română', 'English', 'Français', 'Italiano', 'Español', 'Deutsch', '日本語',
  'Trully', 'TRULLY', "Neon '86", 'OpenSubtitles', 'Jellyfin', 'Plex', '1080p', '4K (Chromecast Ultra, Google TV)',
  '1 MB/s', '3 MB/s', '5 MB/s', '10 MB/s', '20 MB/s',
]);

function codeTexts() {
  const out = new Map();
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) { if (f.name !== 'locales') walk(p); continue; }
      if (!f.name.endsWith('.js') || f.name === 'i18n.js') continue;
      for (const m of fs.readFileSync(p, 'utf8').matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)) out.set(JSON.parse(m[1]), path.relative(ROOT, p));
    }
  };
  walk(path.join(ROOT, 'src'));
  return out;
}

// ce traduce localizeMarkup la pornire: textele (fără spațiile de la capete) și title / placeholder / aria-label / alt
function pageTexts() {
  const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  let html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
  html = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>|<!--[\s\S]*?-->/g, '');
  const out = new Map();
  for (const m of html.matchAll(/>([^<>]+)</g)) {
    const t = decode(m[1]).trim();
    if (/\p{L}/u.test(t)) out.set(t, 'index.html');
  }
  for (const m of html.matchAll(/\s(?:title|placeholder|aria-label|alt)="([^"]+)"/g)) out.set(decode(m[1]), 'index.html');
  return out;
}

const all = new Map([...codeTexts(), ...pageTexts()]);

test('fiecare text are traducere în engleză', () => {
  i18n.setLanguage('en');
  const missing = [...all].filter(([k]) => !NEUTRAL.has(k) && i18n.tr(k) === k && /\p{L}/u.test(k)).map(([k, f]) => `${f}: ${k}`);
  assert.deepStrictEqual(missing, []);
});

for (const [lang, table] of Object.entries(LOCALES)) {
  test(`fiecare text are traducere în ${lang}`, () => {
    const missing = [...all].filter(([k]) => !NEUTRAL.has(k) && /\p{L}/u.test(k) && !Object.hasOwn(table, k)).map(([k, f]) => `${f}: ${k}`);
    assert.deepStrictEqual(missing, []);
  });
}

test('traducerile păstrează valorile {} (câte una pentru fiecare)', () => {
  const count = (s) => (s.match(/\{\}/g) || []).length;
  const bad = [];
  for (const k of all.keys()) {
    i18n.setLanguage('en');
    if (count(i18n.tr(k)) !== count(k)) bad.push(`en: ${k}`);
    for (const [lang, table] of Object.entries(LOCALES)) if (Object.hasOwn(table, k) && count(table[k]) !== count(k)) bad.push(`${lang}: ${k}`);
  }
  assert.deepStrictEqual(bad, []);
});
