'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { follow, plan, expected, canMirror, COOLDOWN } = require('../src/mirror');

const NOW = 1_000_000;
const st = (state, pos, ago = 0) => ({ state, pos, at: NOW - ago });

test('poziția așteptată crește doar cât timp rulează', () => {
  assert.equal(expected(st('PLAYING', 100, 2000), NOW), 102);
  assert.equal(expected(st('PAUSED', 100, 2000), NOW), 100);
});

test('în sincron: nu face nimic și spune cât e diferența', () => {
  const r = plan(st('PLAYING', 100), st('PLAYING', 99.2), { now: NOW });
  assert.equal(r.action, 'none');
  assert.equal(r.drift, 0.8);
});

test('rămas în urmă cu mai mult de 2 secunde: se derulează la poziția principalului, puțin înainte', () => {
  const r = plan(st('PLAYING', 100), st('PLAYING', 96), { now: NOW });
  assert.equal(r.action, 'seek');
  assert.ok(r.to > 100 && r.to < 101.5, `to=${r.to}`);
  assert.equal(r.drift, 4);
});

test('o ia înainte: se derulează și el înapoi', () => {
  assert.equal(plan(st('PLAYING', 100), st('PLAYING', 105), { now: NOW }).action, 'seek');
});

test('poziția raportată veche se compensează cu timpul scurs (nu derulăm degeaba)', () => {
  // principalul a raportat acum 3 s la 100, însoțitorul acum, la 103: de fapt sunt aliniați
  assert.equal(plan(st('PLAYING', 100, 3000), st('PLAYING', 103), { now: NOW }).action, 'none');
});

test('nu derulează una după alta: respectă pauza dintre corecții', () => {
  const near = NOW - (COOLDOWN - 1000);
  assert.equal(plan(st('PLAYING', 100), st('PLAYING', 90), { now: NOW, lastSeekAt: near }).action, 'none');
  assert.equal(plan(st('PLAYING', 100), st('PLAYING', 90), { now: NOW, lastSeekAt: NOW - COOLDOWN }).action, 'seek');
});

test('„Sincronizează acum” trece peste pauză și peste toleranță', () => {
  const r = plan(st('PLAYING', 100), st('PLAYING', 99.7), { now: NOW, lastSeekAt: NOW - 1000, force: true });
  assert.equal(r.action, 'none', 'sub 0,4 s nu merită nici așa');
  assert.equal(plan(st('PLAYING', 100), st('PLAYING', 98.5), { now: NOW, lastSeekAt: NOW - 1000, force: true }).action, 'seek');
});

test('pauza și reluarea principalului se duc și la însoțitor', () => {
  assert.equal(plan(st('PAUSED', 100), st('PLAYING', 100), { now: NOW }).action, 'pause');
  assert.equal(plan(st('PLAYING', 100), st('PAUSED', 100), { now: NOW }).action, 'play');
});

test('pe pauză, imaginea trebuie să fie aceeași (toleranță mică)', () => {
  assert.equal(plan(st('PAUSED', 100), st('PAUSED', 100.3), { now: NOW }).action, 'none');
  const r = plan(st('PAUSED', 100), st('PAUSED', 97), { now: NOW });
  assert.equal(r.action, 'seek');
  assert.equal(r.to, 100);
});

test('cât se încarcă sau dacă s-a oprit, nu atinge nimic', () => {
  for (const [a, b] of [['PLAYING', 'BUFFERING'], ['BUFFERING', 'PLAYING'], ['PLAYING', 'IDLE'], ['IDLE', 'PLAYING']]) {
    const r = plan(st(a, 100), st(b, 10), { now: NOW });
    assert.equal(r.action, 'none', `${a}/${b}`);
    assert.equal(r.drift, null);
  }
  assert.deepEqual(plan(null, st('PLAYING', 1)), { action: 'none', drift: null });
});

test('doar dispozitivele din rețea pot reda simultan (nu fereastra Trully, nu mpv)', () => {
  assert.equal(canMirror({ id: 'a', address: '1.2.3.4' }), true);
  assert.equal(canMirror({ id: 'local', local: true }), false);
  assert.equal(canMirror({ id: 'native', native: true }), false);
  assert.equal(canMirror(null), false);
});

test('cât durează reluarea pe un televizor se învață din decalajul rămas după derulare', () => {
  const { nextLead } = require('../src/mirror');
  assert.equal(nextLead(undefined, 0), 0.8, 'fără măsurătoare: valoarea implicită');
  assert.ok(Math.abs(nextLead(0.8, 1.6) - 2.08) < 1e-9, 'a rămas în urmă cu 1,6 s: derulăm mai înainte data viitoare');
  assert.ok(Math.abs(nextLead(2.08, -1) - 1.28) < 1e-9, 'a ajuns prea înainte: mai puțin');
  assert.equal(nextLead(7.9, 5), 8, 'plafon');
  assert.equal(nextLead(0.4, -10), 0.3, 'podea');
  assert.equal(plan(st('PLAYING', 100), st('PLAYING', 96), { now: NOW, lead: 3 }).to, 103);
});

test('calculatorul urmează televizorul: viteză puțin schimbată, salt doar la diferență mare', () => {
  assert.deepEqual(follow(0.03), { jump: false, rate: 1 });
  assert.deepEqual(follow(-0.2), { jump: false, rate: 0.95 });
  assert.deepEqual(follow(1), { jump: false, rate: 1.08 });
  assert.deepEqual(follow(-3), { jump: true, rate: 1 });
});
