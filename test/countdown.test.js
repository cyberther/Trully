// Numărătoarea „Episodul următor”, calculată de ecran între două actualizări de la Trully: bara se umple
// continuu și secundele scad exact o dată pe secundă, oricât de neregulat vin actualizările.
const test = require('node:test');
const assert = require('node:assert');
const { countdownAt } = require('../src/renderer/countdown');

const p = { remaining: 7.4, total: 10, running: true };

test('între actualizări, timpul rămas scade continuu cât rulează filmul', () => {
  assert.deepStrictEqual(countdownAt(p, 0), { seconds: 8, fraction: 0.26 });
  const a = countdownAt(p, 300);
  const b = countdownAt(p, 600);
  assert.ok(b.fraction > a.fraction && a.fraction > 0.26, 'bara crește la fiecare cadru, nu în trepte');
  assert.strictEqual(countdownAt(p, 400).seconds, 7, 'secunda se schimbă exact când trece');
});

test('pe pauză, numărătoarea stă pe loc', () => {
  const paused = { ...p, running: false };
  assert.deepStrictEqual(countdownAt(paused, 5000), countdownAt(paused, 0));
});

test('nu trece de capăt: bara plină, cel puțin 1 s afișat până trece Trully la episodul următor', () => {
  assert.deepStrictEqual(countdownAt(p, 60000), { seconds: 1, fraction: 1 });
});

test('actualizare de la o versiune mai veche (doar secunde rotunjite): merge ca înainte', () => {
  assert.deepStrictEqual(countdownAt({ seconds: 6 }, 0), { seconds: 6, fraction: 0.4 });
});
