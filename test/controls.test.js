// Comenzile de redare: derularea și volumul de pe telefon.
const test = require('node:test');
const assert = require('node:assert');
const { seekTarget, phoneVolume } = require('../src/controls');

test('derularea se oprește la o secundă înainte de final', () => {
  assert.strictEqual(seekTarget(1800, 5400), 1800);
  assert.strictEqual(seekTarget(9999, 5400), 5399);
  assert.strictEqual(seekTarget(-30, 5400), 0);
});

test('durata necunoscută: derularea merge unde ai cerut, nu la început', () => {
  assert.strictEqual(seekTarget(1800, 0), 1800);
  assert.strictEqual(seekTarget(1800, 0.5), 1800);
  assert.strictEqual(seekTarget(1800, undefined), 1800);
  assert.strictEqual(seekTarget(1800, NaN), 1800);
  assert.strictEqual(seekTarget(-5, 0), 0);
});

test('volumul de pe telefon urcă și coboară în pași de 5%', () => {
  assert.strictEqual(phoneVolume(0.3, 1), 0.35);
  assert.strictEqual(phoneVolume(0.3, -1), 0.25);
  assert.strictEqual(phoneVolume(1, 1), 1);
});

test('volumul 0 e o valoare reală: nu sare la 45% sau 55%', () => {
  assert.strictEqual(phoneVolume(0, -1), 0);
  assert.strictEqual(phoneVolume(0, 1), 0.05);
  assert.strictEqual(phoneVolume(0.05, -1), 0);
});

test('volumul necunoscut pornește de la jumătate', () => {
  assert.strictEqual(phoneVolume(undefined, 1), 0.55);
  assert.strictEqual(phoneVolume(null, -1), 0.45);
});
