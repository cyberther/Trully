// Telecomanda de pe telefon folosește aceleași culori ca aplicația de pe calculator, în fiecare temă.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const SHARED = ['--ground', '--raised', '--surface', '--surface-2', '--line', '--text', '--text-2', '--text-3', '--amber', '--amber-ink', '--amber-hover', '--accent-rgb', '--text-rgb', '--ground-rgb'];

// variabilele din primul bloc al selectorului dat (doar declarațiile de culoare de la început)
function tokens(css, selector) {
  const start = css.indexOf(selector + ' {');
  assert.ok(start >= 0, 'lipsește ' + selector);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().toUpperCase()]));
}

const remote = read('src/remote/remote.css');
const desktop = read('src/renderer/style.css');
const themes = read('src/renderer/themes.css');

for (const [name, remoteSel, desktopCss, desktopSel] of [
  ['clasică', ':root', desktop, ':root'],
  ['neon', 'html[data-theme="neon"]', themes, 'html[data-theme="neon"]'],
  ['grilă', 'html[data-theme="grid"]', themes, 'html[data-theme="grid"]'],
  ['galaxie', 'html[data-theme="galaxy"]', themes, 'html[data-theme="galaxy"]'],
]) {
  test(`tema ${name}: telecomanda are culorile aplicației`, () => {
    const r = tokens(remote, remoteSel);
    const d = tokens(desktopCss, desktopSel);
    const diff = SHARED.filter((k) => k in r && k in d && r[k] !== d[k]).map((k) => `${k}: telefon ${r[k]}, calculator ${d[k]}`);
    assert.deepStrictEqual(diff, []);
  });
}
