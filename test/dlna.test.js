// Televizoarele DLNA: un televizor care răspunde la fiecare căutare rămâne în listă,
// iar unul adăugat după IP e găsit prin întrebare directă (unicast).
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const http = require('http');
const { DlnaDiscovery } = require('../src/dlna');

const DESC = (port) => `<?xml version="1.0"?><root><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>[TV] Samsung Test</friendlyName>
<manufacturer>Samsung Electronics</manufacturer><modelName>UE55TEST</modelName><UDN>uuid:test-tv-1</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>http://127.0.0.1:${port}/avt</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType><controlURL>http://127.0.0.1:${port}/cm</controlURL></service>
</serviceList></device></root>`;

// un televizor fals: descrierea pe HTTP și răspunsul la M-SEARCH pe UDP (doar la cereri unicast)
async function fakeTv() {
  const server = http.createServer((req, res) => {
    if (req.url === '/cm') { res.end('<s:Envelope><s:Body><u:GetProtocolInfoResponse><Sink>http-get:*:video/mp4:*</Sink></u:GetProtocolInfoResponse></s:Body></s:Envelope>'); return; }
    res.end(DESC(server.address().port));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const udp = dgram.createSocket('udp4');
  let searches = 0;
  udp.on('message', (m, r) => {
    if (!/M-SEARCH/.test(m.toString())) return;
    searches++;
    const reply = Buffer.from(['HTTP/1.1 200 OK', 'ST: urn:schemas-upnp-org:device:MediaRenderer:1', `LOCATION: http://127.0.0.1:${server.address().port}/desc.xml`, '', ''].join('\r\n'));
    udp.send(reply, r.port, r.address);
  });
  await new Promise((r) => udp.bind(0, '127.0.0.1', r));
  return { port: udp.address().port, searches: () => searches, close: () => { udp.close(); server.close(); } };
}

test('televizorul adăugat după IP e găsit prin întrebare directă', async () => {
  const tv = await fakeTv();
  const d = new DlnaDiscovery(() => {}, { ssdpPort: tv.port });
  try {
    const found = await d.probeAddress('127.0.0.1', '127.0.0.1', { timeout: 3000 });
    assert.ok(found, 'televizorul răspunde');
    assert.strictEqual(found.name, '[TV] Samsung Test');
    assert.ok(d.pinned.has('127.0.0.1'));
    assert.strictEqual(d.list().length, 1);
  } finally { d.stop(); tv.close(); }
});

test('nimic la adresă: probeAddress întoarce null', async () => {
  const d = new DlnaDiscovery(() => {}, { ssdpPort: 9 });
  try { assert.strictEqual(await d.probeAddress('127.0.0.1', '127.0.0.1', { timeout: 800 }), null); }
  finally { d.stop(); }
});

test('un televizor care răspunde la fiecare căutare nu iese din listă', async () => {
  const tv = await fakeTv();
  const d = new DlnaDiscovery(() => {}, { ssdpPort: tv.port, sweepDelay: 400 });
  try {
    assert.ok(await d.probeAddress('127.0.0.1', '127.0.0.1', { timeout: 3000 }));
    // mai multe căutări decât MISSED_SCANS; televizorul răspunde la fiecare
    for (let i = 0; i < 5; i++) {
      d.scan(['127.0.0.1']);
      await new Promise((r) => setTimeout(r, 600));
      assert.strictEqual(d.list().length, 1, `după căutarea ${i + 1} televizorul e încă în listă`);
    }
    assert.ok(tv.searches() >= 5);
  } finally { d.stop(); tv.close(); }
});

const { dlnaPrefs, dlnaCaps } = require('../src/dlna');
const samsung = { name: '[TV] Samsung Q60 Series', model: 'Samsung Electronics QE55Q60', dlna: { sink: 'http-get:*:video/mp4:*' } };
const lg = { name: 'LG webOS TV', model: 'LG Electronics OLED55', dlna: { sink: 'http-get:*:video/mp4:*' } };
const unknown = { name: 'Media Renderer', model: 'Acme Box', dlna: { sink: 'http-get:*:video/mp4:*' } };

test('subtitrarea: implicit separat la Samsung, în imagine la rest', () => {
  assert.strictEqual(dlnaPrefs(samsung).subs, 'separate');
  assert.strictEqual(dlnaPrefs(lg).subs, 'burn');
  assert.strictEqual(dlnaPrefs(unknown).subs, 'burn');
});

test('alegerea salvată pentru un televizor are prioritate', () => {
  assert.strictEqual(dlnaPrefs(lg, { subs: 'separate' }).subs, 'separate');
  assert.strictEqual(dlnaPrefs(samsung, { subs: 'burn' }).subs, 'burn');
  assert.strictEqual(dlnaPrefs(samsung, { subs: 'altceva' }).subs, 'separate');
});

test('HDR: automat da la mărcile moderne, nu la cele necunoscute; alegerea îl forțează', () => {
  assert.strictEqual(dlnaCaps(samsung).hdr, true);
  assert.strictEqual(dlnaCaps(lg).hdr, true);
  assert.strictEqual(dlnaCaps(unknown).hdr, false);
  assert.strictEqual(dlnaCaps(samsung, dlnaPrefs(samsung, { hdr: 'no' })).hdr, false);
  assert.strictEqual(dlnaCaps(unknown, dlnaPrefs(unknown, { hdr: 'yes' })).hdr, true);
});
