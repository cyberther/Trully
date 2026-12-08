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

test('Samsung vechi (2012): doar ce anunță în listă, fără HEVC, HDR sau 4K', () => {
  const old = { name: '[TV]UE32EH6030', model: 'Samsung Electronics UE32EH6030', dlna: { sink: 'http-get:*:video/x-mkv:*,http-get:*:video/mp4:*' } };
  const caps = dlnaCaps(old);
  assert.deepStrictEqual([caps.mkv, caps.hevc, caps.hdr, caps.uhd], [true, false, false, false]);
  assert.strictEqual(dlnaPrefs(old).subs, 'separate');
  for (const name of ['UE40F6400', 'LE32C450', 'PS51D490', 'UN46ES6100']) assert.strictEqual(dlnaCaps({ ...old, name, model: 'Samsung Electronics ' + name }).hevc, false, name);
  for (const name of ['UE55RU7100', 'UE43TU7000', 'QE55Q60', 'UE55AU7100', 'UE55CU7100', 'UE50DU7100', 'UE40H6400']) assert.strictEqual(dlnaCaps({ ...old, name, model: 'Samsung Electronics ' + name }).hevc, true, name);
});

// ---------- Sesiunea: un televizor fals care răspunde la comenzile SOAP ----------

const { DlnaSession } = require('../src/dlna');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// starts: ce face la Play ('play' = redă, 'error' = refuză fișierul, 'nothing' = rămâne oprit)
// slowPlay: răspunsul la Play vine abia după atâtea ms, după ce filmul pornește (ca LG UN73);
// busyOnce: primul SetAVTransportURI e refuzat cu 701 „Transition not available”
async function soapTv({ starts = 'play', slowUri = 0, slowPlay = 0, busyOnce = false } = {}) {
  const tv = { state: 'STOPPED', status: 'OK', rel: '0:00:00', actions: [], starts, busyOnce };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const action = /#(\w+)/.exec(req.headers.soapaction)[1];
      if (!/^Get/.test(action)) tv.actions.push(action);
      if (action === 'Stop') tv.state = 'STOPPED';
      if (action === 'SetAVTransportURI' && tv.busyOnce) {
        tv.busyOnce = false;
        res.statusCode = 500;
        res.end('<s:Fault><UPnPError><errorCode>701</errorCode><errorDescription>Transition not available</errorDescription></UPnPError></s:Fault>');
        return;
      }
      if (action === 'SetAVTransportURI') { tv.status = 'OK'; await sleep(slowUri); }
      if (action === 'Play' && slowPlay) { setTimeout(() => { if (tv.starts === 'play') tv.state = 'PLAYING'; }, slowPlay / 2); await sleep(slowPlay); }
      if (action === 'Play' && tv.starts === 'play') tv.state = 'PLAYING';
      if (action === 'Play' && tv.starts === 'error') tv.status = 'ERROR_OCCURRED';
      if (action === 'Pause') tv.state = 'PAUSED_PLAYBACK';
      res.end(`<a><CurrentTransportState>${tv.state}</CurrentTransportState><CurrentTransportStatus>${tv.status}</CurrentTransportStatus><RelTime>${tv.rel}</RelTime></a>`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  tv.device = { dlna: { avt: `http://127.0.0.1:${server.address().port}/avt`, rc: null, sink: '' } };
  tv.close = () => { server.closeAllConnections(); server.close(); };
  return tv;
}

const film = (live) => ({ contentId: 'http://pc/v/ab/' + (live ? 'stream.ts' : 'file'), contentType: live ? 'video/mp2t' : 'video/mp4', duration: 3600, dlna: { live },
  tracks: [{ trackId: 1, trackContentId: 'http://pc/v/ab/sub/1.vtt' }] });

async function withTv(opts, sessionOpts, run) {
  const tv = await soapTv(opts);
  const s = new DlnaSession(tv.device, () => {}, sessionOpts);
  try { await run(tv, s); } finally { s.close(); tv.close(); }
}

test('derularea înapoi de la generic nu e luată drept final de film', () => withTv({ slowUri: 300 }, {}, async (tv, s) => {
  await s.load(film(true), { currentTime: 3590 });
  assert.strictEqual((await s.status()).playerState, 'PLAYING');
  const seeking = s.seek(100);
  await sleep(100);
  const during = await s.status();
  assert.strictEqual(during.playerState, 'BUFFERING');
  assert.strictEqual(during.idleReason, undefined);
  assert.strictEqual(during.currentTime, 100);
  await seeking;
  assert.strictEqual((await s.status()).playerState, 'PLAYING');
}));

test('o derulare eșuată pe fluxul convertit nu lasă „se încarcă” la nesfârșit', () => withTv({}, {}, async (tv, s) => {
  await s.load(film(true), { currentTime: 100 });
  const good = tv.device.dlna.avt;
  tv.device.dlna.avt = 'http://127.0.0.1:1/avt';
  await assert.rejects(s.seek(500));
  tv.device.dlna.avt = good;
  tv.state = 'STOPPED';
  assert.strictEqual((await s.status()).idleReason, 'CANCELLED');
}));

test('filmul oprit la final e raportat ca terminat', () => withTv({}, {}, async (tv, s) => {
  await s.load(film(false), {});
  tv.rel = '0:59:50';
  await s.status();
  tv.state = 'STOPPED';
  assert.strictEqual((await s.status()).idleReason, 'FINISHED');
}));

test('încărcat pe pauză: apare pe pauză, iar Play pornește de unde era', () => withTv({}, {}, async (tv, s) => {
  const loaded = await s.load(film(true), { currentTime: 100, autoplay: false });
  assert.strictEqual(loaded.playerState, 'PAUSED');
  assert.strictEqual(loaded.currentTime, 100);
  assert.ok(!tv.actions.includes('Play'));
  await s.pause();
  assert.ok(!tv.actions.includes('Pause'), 'un televizor oprit nu primește Pause');
  assert.strictEqual((await s.play()).playerState, 'PLAYING');
}));

test('fișier direct încărcat pe pauză: poziția se aplică la Play', () => withTv({}, {}, async (tv, s) => {
  await s.load(film(false), { currentTime: 600, autoplay: false });
  assert.ok(!tv.actions.includes('Seek'));
  await s.play();
  assert.deepStrictEqual(tv.actions.slice(-2), ['Play', 'Seek']);
}));

test('încărcat pe pauză: derularea și subtitrarea nu pornesc filmul', () => withTv({}, {}, async (tv, s) => {
  await s.load(film(true), { currentTime: 100, autoplay: false });
  assert.strictEqual((await s.seek(900)).currentTime, 900);
  const st = await s.setTracks([1]);
  assert.strictEqual(st.playerState, 'PAUSED');
  assert.strictEqual(st.currentTime, 900);
  assert.ok(!tv.actions.includes('Play'));
}));

test('televizorul care nu poate reda fișierul dă eroare chiar din load, o singură dată', () => withTv({ starts: 'error' }, {}, async (tv, s) => {
  const loaded = await s.load(film(false), { currentTime: 600 });
  assert.strictEqual(loaded.playerState, 'IDLE');
  assert.strictEqual(loaded.idleReason, 'ERROR');
  assert.ok(!tv.actions.includes('Seek'));
  const again = await s.status();
  assert.strictEqual(again.playerState, 'IDLE');
  assert.strictEqual(again.idleReason, undefined);
}));

test('eroarea de la schimbarea subtitrării ajunge și la următoarea verificare', () => withTv({}, {}, async (tv, s) => {
  await s.load(film(true), {});
  tv.starts = 'error';
  await s.setTracks([1]);
  assert.strictEqual((await s.status()).idleReason, 'ERROR');
}));

test('televizorul care nu pornește deloc dă eroare după termenul limită', () => withTv({ starts: 'nothing' }, { startWait: 100, startTimeout: 600 }, async (tv, s) => {
  const loaded = await s.load(film(true), {});
  assert.strictEqual(loaded.playerState, 'BUFFERING');
  await sleep(700);
  assert.strictEqual((await s.status()).idleReason, 'ERROR');
}));

test('o încărcare anulată nu mai așteaptă televizorul', () => withTv({ starts: 'nothing' }, {}, async (tv, s) => {
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 200);
  const t0 = Date.now();
  await s.load(film(true), { signal: abort.signal });
  assert.ok(Date.now() - t0 < 3000);
}));

test('televizorul care revine pe alt port primește comenzile la adresa nouă', async () => {
  const serve = async () => {
    const server = http.createServer((req, res) => res.end(DESC(server.address().port).replace(/<service><serviceType>[^<]*ConnectionManager.*<\/service>/, '')));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return server;
  };
  const a = await serve();
  const b = await serve();
  const d = new DlnaDiscovery();
  try {
    for (const server of [a, b]) await d._found(`http://127.0.0.1:${server.address().port}/desc.xml`, '127.0.0.1', '127.0.0.1', new Set());
    assert.strictEqual(d.list().length, 1);
    assert.strictEqual(d.list()[0].dlna.avt, `http://127.0.0.1:${b.address().port}/avt`);
  } finally { for (const server of [a, b]) { server.closeAllConnections(); server.close(); } }
});

test('televizorul care confirmă Play abia după ce pornește filmul nu mai e luat drept mort', () => withTv({ slowPlay: 1200 }, { playTimeout: 300 }, async (tv, s) => {
  const logs = [];
  s.log = (m) => logs.push(m);
  const st = await s.load(film(true), { currentTime: 40 });
  assert.strictEqual(st.playerState, 'PLAYING');
  assert.ok(logs.some((l) => /n-a confirmat Play/.test(l)), logs.join('\n'));
}));

test('„Transition not available” la schimbarea filmului: încă o oprire și încă o încercare', () => withTv({ busyOnce: true }, {}, async (tv, s) => {
  const st = await s.load(film(true), { currentTime: 0 });
  assert.strictEqual(st.playerState, 'PLAYING');
  assert.strictEqual(tv.actions.filter((a) => a === 'SetAVTransportURI').length, 2);
}));

test('o comandă fără răspuns spune în eroare care comandă a expirat', async () => {
  const server = http.createServer(() => {}); // nu răspunde niciodată
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const s = new DlnaSession({ dlna: { avt: `http://127.0.0.1:${server.address().port}/avt`, rc: null, sink: '' } }, () => {});
  try {
    await assert.rejects(s._avt('GetTransportInfo', {}, 300), (e) => e.code === 'ETIMEDOUT' && /GetTransportInfo/.test(e.message));
  } finally { s.close(); server.closeAllConnections(); server.close(); }
});
