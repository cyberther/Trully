// Lista de televizoare: ce nu mai răspunde iese din listă; televizorul pe care rulează un film rămâne.
const test = require('node:test');
const assert = require('node:assert');
const { Discovery } = require('../src/discovery');

// o Discovery fără rețea: dispozitivele sunt puse direct, iar „răspunde?” e controlat de test
function setup() {
  const up = new Set(['cast1', 'trullytv:tv1']);
  const removed = [];
  const d = new Discovery(() => {}, { probe: async (address) => up.has(address) });
  d.dlna = { scan() {}, list: () => [], get() {}, stop() {}, on() {} };
  const devices = new Map([
    ['cast1', { id: 'cast1', fqdn: 'cast1._googlecast._tcp.local', name: 'Sufragerie', address: 'cast1', port: 8009 }],
    ['trullytv:tv1', { id: 'trullytv:tv1', fqdn: 'tv1._trully._tcp.local', name: 'Dormitor', address: 'trullytv:tv1', port: 47830, trullyTv: true }],
  ]);
  const browser = { removeService: (f) => removed.push(f) };
  d.interfaces.set('192.168.1.10', { devices, browser, tvBrowser: browser });
  return { d, up, removed, names: () => d.list().map((x) => x.name) };
}

test('un televizor care nu mai răspunde iese din listă după 3 verificări (și din cache-ul mDNS)', async () => {
  const { d, up, removed, names } = setup();
  let changes = 0;
  d.on('change', () => changes++);
  up.delete('cast1');
  await d.check();
  await d.check();
  assert.deepStrictEqual(names(), ['Dormitor', 'Sufragerie'], 'nu dispare la primele ratări (Wi-Fi-ul pierde pachete)');
  await d.check();
  assert.deepStrictEqual(names(), ['Dormitor']);
  assert.deepStrictEqual(removed, ['cast1._googlecast._tcp.local'], 'scos și din biblioteca mDNS, ca să poată reapărea');
  assert.strictEqual(changes, 1);
});

test('un răspuns între ratări le șterge numărătoarea', async () => {
  const { d, up, names } = setup();
  up.delete('cast1');
  await d.check();
  await d.check();
  up.add('cast1');
  await d.check();
  up.delete('cast1');
  await d.check();
  await d.check();
  assert.ok(names().includes('Sufragerie'));
});

test('televizorul pe care rulează un film rămâne în listă', async () => {
  const { d, up, names } = setup();
  d.keep = (id) => id === 'cast1';
  up.delete('cast1');
  for (let i = 0; i < 5; i++) await d.check();
  assert.ok(names().includes('Sufragerie'));
});

test('lista deschisă de utilizator: ce nu răspunde de două ori la 2 s distanță iese imediat', async () => {
  const { d, up, names } = setup();
  up.delete('trullytv:tv1');
  const t0 = Date.now();
  await d.check(true);
  assert.deepStrictEqual(names(), ['Sufragerie']);
  assert.ok(Date.now() - t0 < 4000);
});
