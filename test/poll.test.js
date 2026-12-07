// Verificarea repetată (de exemplu confirmarea Plex): una câte una, niciodată două deodată.
const test = require('node:test');
const assert = require('node:assert');
const { pollSequential } = require('../src/renderer/poll');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('o verificare lentă nu pornește alta peste ea; rezultatul vine o singură dată', async () => {
  let running = 0, most = 0, calls = 0;
  const p = pollSequential(async () => {
    calls++;
    running++; most = Math.max(most, running);
    await sleep(60); // mai lentă decât pauza dintre verificări
    running--;
    return calls >= 3 ? 'gata' : undefined;
  }, { every: 10, timeout: 5000 });
  assert.deepStrictEqual(await p.promise, { value: 'gata' });
  assert.strictEqual(most, 1);
  await sleep(100);
  assert.strictEqual(calls, 3, 'după rezultat nu mai verifică nimic');
});

test('fără rezultat până la limită: se termină cu timedOut', async () => {
  const p = pollSequential(async () => undefined, { every: 10, timeout: 60 });
  assert.deepStrictEqual(await p.promise, { timedOut: true });
});

test('o verificare care aruncă o eroare e doar încă o încercare', async () => {
  let n = 0;
  const p = pollSequential(async () => { if (++n < 2) throw new Error('rețea'); return 7; }, { every: 10, timeout: 5000 });
  assert.deepStrictEqual(await p.promise, { value: 7 });
});

test('oprită (fereastra închisă): nu mai verifică și se termină cu stopped', async () => {
  let calls = 0;
  const p = pollSequential(async () => { calls++; return undefined; }, { every: 10, timeout: 5000 });
  await sleep(35);
  p.stop();
  const seen = calls;
  assert.deepStrictEqual(await p.promise, { stopped: true });
  await sleep(50);
  assert.strictEqual(calls, seen);
});
