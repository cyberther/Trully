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

test('un Chromecast adăugat după IP și găsit apoi și prin mDNS apare o singură dată, cu numele lui', () => {
  const { d } = setup();
  const id = d.addManual('cast1');
  const list = d.list();
  assert.strictEqual(list.filter((x) => x.address === 'cast1').length, 1);
  const tv = list.find((x) => x.address === 'cast1');
  assert.strictEqual(tv.id, id, 'rămâne cel adăugat (alegerea și „uită” merg mai departe)');
  assert.strictEqual(tv.name, 'Sufragerie');
  // un grup Cast are aceeași adresă dar alt port: rămâne separat
  d.interfaces.get('192.168.1.10').devices.set('grp', { id: 'grp', name: 'Toată casa', address: 'cast1', port: 32187, group: true });
  assert.ok(d.list().some((x) => x.id === 'grp'));
});

test('aplicația Trully se adaugă după IP, iar boxele sunt marcate fără imagine', async () => {
  const http = require('node:http');
  const { Discovery } = require('../src/discovery');
  const server = http.createServer((_q, res) => res.end(JSON.stringify({ id: 'abc123def456', name: 'TV de probă' })));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const d = new Discovery(() => {});
  assert.deepEqual(await d.tvInfo('127.0.0.1', server.address().port), { id: 'abc123def456', name: 'TV de probă' });
  server.close();
  const id = d.addManualTv({ id: 'abc123def456', name: 'TV de probă' }, '192.168.1.60');
  assert.equal(d.get(id).trullyTv, true);
  d.forgetManual('192.168.1.60');
  assert.equal(d.get(id), undefined);
  const found = new Map();
  for (const [ca, name] of [['4101', 'TV'], ['2052', 'Boxă'], [undefined, 'Necunoscut']]) {
    d._add({ name, txt: { id: name, ca }, addresses: ['192.168.1.70'] }, '192.168.1.2', found);
  }
  assert.deepEqual([...found.values()].map((x) => x.noVideo), [false, true, false]);
});
