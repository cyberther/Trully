// „Acest calculator”: încărcarea se termină când filmul pornește, când e oprit sau când e cerut altul.
const test = require('node:test');
const assert = require('node:assert');
const { LocalSession } = require('../src/local-session');

const settled = (p, ms = 200) => Promise.race([p.then(() => 'rezolvat', (e) => 'respins: ' + e.message), new Promise((r) => setTimeout(() => r('încă așteaptă'), ms))]);

test('filmul pornit în fereastră: încărcarea se termină cu starea lui', async () => {
  const sent = [];
  const s = new LocalSession((ch, msg) => sent.push([ch, msg]));
  const p = s.load({}, {});
  const { seq } = sent[0][1];
  s.report({ seq, loaded: true, playerState: 'PLAYING', currentTime: 3 });
  assert.strictEqual((await p).playerState, 'PLAYING');
});

test('Stop apăsat cât se încarcă: încărcarea se termină imediat, nu după un minut', async () => {
  const s = new LocalSession(() => {});
  const p = s.load({}, {});
  await s.stop();
  assert.match(await settled(p), /^respins/);
});

test('alt film cerut între timp (semnalul de anulare): încărcarea veche se termină imediat', async () => {
  const s = new LocalSession(() => {});
  const ctrl = new AbortController();
  const p = s.load({}, { signal: ctrl.signal });
  ctrl.abort();
  assert.match(await settled(p), /^respins/);
  assert.strictEqual(s.pending, null);
});

test('semnalul nu ajunge la interfață (nu poate fi trimis prin IPC)', () => {
  const sent = [];
  const s = new LocalSession((ch, msg) => sent.push(msg));
  s.load({}, { signal: new AbortController().signal, currentTime: 5 }).catch(() => {});
  assert.strictEqual(sent[0].opts.signal, undefined);
  assert.strictEqual(sent[0].opts.currentTime, 5);
  s.close();
});
