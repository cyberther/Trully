// Diagnosticul „Nu-mi apare televizorul”: din fapte (rețea, răspunsuri SSDP, televizoare găsite) spune ce e greșit.
const test = require('node:test');
const assert = require('node:assert');
const { analyze, networkFacts } = require('../src/netcheck');

const wifi = { name: 'Wi-Fi', address: '192.168.1.20', netmask: '255.255.255.0', linkLocal: false, vpn: false, virtual: false };
const pc = { id: 'local', local: true, name: 'Acest calculator' };

test('Samsung care răspunde, dar nu ca televizor DLNA: spune unde e setarea', () => {
  const r = analyze({ platform: 'win32', net: [wifi], devices: [pc],
    responders: [{ address: '192.168.1.5', server: 'Linux/9.0 UPnP/1.0 Samsung UPnP SDK/1.0', usn: '', st: [], name: '[TV] Samsung 7 Series' }] });
  assert.strictEqual(r.ok, false);
  const w = r.checks.find((c) => /Samsung 7 Series/.test(c.title));
  assert.ok(w, 'televizorul e numit');
  assert.match(w.text, /Manager conectare dispozitiv/);
});

test('nimic nu răspunde pe Mac: permisiunea Rețea locală', () => {
  const r = analyze({ platform: 'darwin', net: [wifi], devices: [pc], responders: [] });
  assert.match(r.verdict, /Nimic din rețea/);
  assert.ok(r.checks.some((c) => /Local Network/.test(c.text)));
});

test('VPN pornit e semnalat', () => {
  const nics = { 'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.20', netmask: '255.255.255.0' }],
    'NordLynx': [{ family: 'IPv4', internal: false, address: '10.5.0.2', netmask: '255.255.255.255' }] };
  const net = networkFacts(nics);
  assert.deepStrictEqual(net.map((n) => n.vpn), [false, true]);
  const r = analyze({ platform: 'win32', net, devices: [pc], responders: [{ address: '192.168.1.1', server: 'router', usn: '', st: [] }] });
  assert.match(r.verdict, /VPN/);
});

test('televizor găsit și nimic suspect: totul în regulă', () => {
  const r = analyze({ platform: 'win32', net: [wifi], responders: [{ address: '192.168.1.9', server: 'Sony BRAVIA', usn: '', st: [] }],
    devices: [pc, { id: 'cast1', name: 'BRAVIA 8 II', address: '192.168.1.9' }] });
  assert.strictEqual(r.ok, true);
  assert.ok(r.checks.some((c) => /BRAVIA 8 II/.test(c.text)));
});

test('fără adresă de la router (169.254)', () => {
  const r = analyze({ platform: 'win32', net: [{ ...wifi, address: '169.254.3.4', linkLocal: true }], devices: [pc], responders: [] });
  assert.match(r.verdict, /nu e conectat/);
});
