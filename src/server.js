// Server HTTP local din care Chromecast-ul citește filmul, segmentele HLS și subtitrările.
const http = require('http');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

// Ce cer televizoarele DLNA: cum se transmite fluxul și, la Samsung / LG, adresa subtitrării.
const DLNA_FILE = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';
const DLNA_LIVE = 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01500000000000000000000000000000';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept-Encoding',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

class MediaServer {
  constructor(log) {
    this.items = new Map(); // token -> item
    this.streams = new Map(); // cale fișier în descărcare -> { token, length, open(start, end) }
    this.log = log || (() => {});
  }

  // Un fișier care încă se descarcă (torrent): îl citim prin open(), nu de pe disc.
  // Întoarce adresa locală pentru FFmpeg / ffprobe.
  addStream(file, source) {
    const token = crypto.randomBytes(12).toString('hex');
    this.streams.set(file, { ...source, token });
    return `http://127.0.0.1:${this.port}/t/${token}/${encodeURIComponent(require('path').basename(file))}`;
  }

  removeStream(file) { this.streams.delete(file); }

  // Port fix (preferred), ca linkul telecomenzii de pe telefon să rămână valabil; dacă e ocupat, oricare.
  start(preferred = 0) {
    const handler = (req, res) => this.handle(req, res).catch((e) => {
      this.log('eroare server: ' + e.message);
      if (!res.headersSent) res.writeHead(500, CORS);
      res.end();
    });
    this.server = http.createServer(handler);
    const listen = (port) => new Promise((resolve, reject) => {
      const onError = (e) => { this.server.off('listening', onOk); reject(e); };
      const onOk = () => { this.server.off('error', onError); resolve(); };
      this.server.once('error', onError);
      this.server.once('listening', onOk);
      this.server.listen(port, '0.0.0.0');
    });
    return listen(preferred).catch(() => listen(0)).then(() => {
      this.port = this.server.address().port;
      // portul la care îl găsește telecomanda de pe telefon (cel fix, salvat în linkul de pe telefon)
      this.phonePort = this.port;
      if (preferred && this.port !== preferred) this.claimLater(handler, preferred);
      return this.port;
    });
  }

  // Portul fix e ocupat la pornire (Trully vechi încă se închide după o actualizare, de exemplu): pornim pe
  // altul, ca aplicația să nu aștepte, și preluăm portul fix imediat ce se eliberează (până la 2 minute).
  // Așa linkul telecomenzii salvat pe telefon merge mai departe.
  claimLater(handler, port) {
    this.log(`portul ${port} e ocupat: îl preiau pentru telecomandă când se eliberează`);
    let tries = 0;
    const attempt = () => {
      const extra = http.createServer(handler);
      extra.once('error', () => {
        extra.close();
        if (++tries < 120) this.claimTimer = setTimeout(attempt, 1000);
        else this.log(`portul ${port} a rămas ocupat: telecomanda de pe telefon are nevoie de linkul nou`);
      });
      extra.listen(port, '0.0.0.0', () => { this.extra = extra; this.phonePort = port; this.log(`portul ${port} e liber acum: telecomanda îl folosește`); });
    };
    attempt();
  }

  // ---------- Telecomanda de pe telefon (/r/<cod secret>/...) ----------
  // remote: { token(), page(name) -> { body, type } | null, state(), command(body), art() -> Buffer | null }
  async handleRemote(req, res, token, rest) {
    const want = Buffer.from(this.remote.token());
    const got = Buffer.from(token);
    const headers = {
      'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self' http:; connect-src 'self' http:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    };
    // Telecomanda deschisă de la adresa veche cere datele de la adresa nouă: permitem cererile din altă origine.
    // Ce le apără e calea secretă (codul), verificată mai jos, nu originea.
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) { res.writeHead(404, headers); return res.end(); }
    // fără „/” la final, adresele relative (stil, script, manifest) n-ar merge
    if (rest === '') { res.writeHead(301, { ...headers, Location: `/r/${token}/` }); return res.end(); }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...headers, ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' });
      return res.end();
    }
    // Starea, trimisă de îndată ce se schimbă, pe o singură conexiune deschisă (în loc de o întrebare pe secundă).
    if (rest === '/events' && req.method === 'GET') {
      if (this.remote.seen) this.remote.seen(req.socket.remoteAddress);
      res.writeHead(200, { ...headers, ...cors, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
      req.socket.setTimeout(0);
      req.socket.setNoDelay(true);
      let last = '';
      let busy = false;
      let iv, hb;
      // închiderea se ascultă înainte de prima stare: un telefon care pleacă chiar acum (o reîncărcare a
      // paginii) ar lăsa altfel verificarea pornită până la închiderea aplicației
      let gone = false;
      res.on('close', () => { gone = true; clearInterval(iv); clearInterval(hb); });
      const tick = async () => {
        if (busy || gone) return;
        busy = true;
        try {
          const s = JSON.stringify(await this.remote.state());
          if (s !== last && !gone) { last = s; res.write('data: ' + s + '\n\n'); }
        } catch (_) {} finally { busy = false; }
      };
      await tick();
      if (gone) return;
      iv = setInterval(tick, 400);
      hb = setInterval(() => res.write(': \n\n'), 15000);
      return;
    }
    if (rest === '/state' && req.method === 'GET') {
      if (this.remote.seen) this.remote.seen(req.socket.remoteAddress);
      res.writeHead(200, { ...headers, ...cors, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(await this.remote.state()));
    }
    if (rest === '/cmd' && req.method === 'POST') {
      // octeții se adună și devin text abia la final: o literă ca „Ș” poate cădea între două pachete
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16384) { res.writeHead(413, headers); return res.end(); }
        chunks.push(chunk);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { res.writeHead(400, headers); return res.end(); }
      const out = await this.remote.command(data);
      res.writeHead(200, { ...headers, ...cors, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(out));
    }
    if (rest === '/torrents' && req.method === 'GET' && this.remote.torrents) {
      res.writeHead(200, { ...headers, ...cors, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(await this.remote.torrents()));
    }
    if (rest === '/library' && req.method === 'GET' && this.remote.library) {
      res.writeHead(200, { ...headers, ...cors, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(await this.remote.library()));
    }
    const img = rest.match(/^\/img-([0-9a-f]{16})\.jpg$/);
    if (img && req.method === 'GET' && this.remote.image) {
      const jpg = await this.remote.image(img[1]).catch(() => null);
      if (!jpg) { res.writeHead(404, headers); return res.end(); }
      res.writeHead(200, { ...headers, ...cors, 'Cache-Control': 'private, max-age=86400', 'Content-Type': 'image/jpeg', 'Content-Length': jpg.length });
      return res.end(jpg);
    }
    if (rest === '/art' && req.method === 'GET') {
      const jpg = await this.remote.art().catch(() => null);
      if (!jpg) { res.writeHead(204, headers); return res.end(); }
      res.writeHead(200, { ...headers, ...cors, 'Content-Type': 'image/jpeg', 'Content-Length': jpg.length });
      return res.end(jpg);
    }
    const page = req.method === 'GET' && this.remote.page(rest === '' || rest === '/' ? 'index.html' : rest.slice(1));
    if (!page) { res.writeHead(404, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'Content-Type': page.type });
    return res.end(page.body);
  }

  // Item: { file, contentType, hls?: HlsSession, subs: Map<id, () => Promise<string vtt>> }
  register(item) {
    const token = crypto.randomBytes(12).toString('hex');
    this.items.set(token, item);
    return token;
  }

  async unregister(token) {
    const item = this.items.get(token);
    this.items.delete(token);
    if (item && item.hls) await item.hls.destroy();
    if (item && item.ts) await item.ts.destroy();
  }

  urlFor(deviceAddress, token, rest, localAddress = localAddressFor(deviceAddress)) {
    return `http://${localAddress}:${this.port}/v/${token}/${rest}`;
  }

  async handle(req, res) {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    const r = this.remote && req.url.match(/^\/r\/([0-9a-f]{32})(\/[a-z0-9.-]*)?(?:\?.*)?$/);
    if (r) return this.handleRemote(req, res, r[1], r[2] || '');
    // flux torrent pentru FFmpeg (doar de pe acest calculator)
    const t = req.url.match(/^\/t\/([0-9a-f]+)\//);
    if (t) {
      const local = /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress || '');
      const entry = local && [...this.streams.entries()].find(([, s]) => s.token === t[1]);
      if (!entry) { res.writeHead(404, CORS); return res.end(); }
      return this.sendFile(req, res, entry[0], 'application/octet-stream');
    }
    const m = req.url.split('?')[0].match(/^\/v\/([0-9a-f]+)\/(.+)$/);
    const item = m && this.items.get(m[1]);
    if (!item) { res.writeHead(404, CORS); return res.end(); }
    const rest = m[2];
    const query = new URL(req.url, 'http://x').searchParams;
    // la DLNA: subtitrarea aleasă (?sub=N) se anunță în antet, ca SRT
    const dlna = {};
    if (item.dlna) {
      dlna['transferMode.dlna.org'] = 'Streaming';
      const sub = Number(query.get('sub'));
      if (sub && item.subs && item.subs.has(sub)) dlna['CaptionInfo.sec'] = `http://${req.headers.host}/v/${m[1]}/sub/${sub}.srt`;
    }

    if (rest === 'file') return this.sendFile(req, res, item.file, item.contentType, item.dlna ? { ...dlna, 'contentFeatures.dlna.org': DLNA_FILE } : null);

    if (rest === 'stream.ts' && item.ts) {
      const t = Math.max(0, Number(query.get('t')) || 0);
      return item.ts.pipe(req, res, t, { ...CORS, ...dlna, 'Content-Type': 'video/mpeg', 'contentFeatures.dlna.org': DLNA_LIVE, 'Cache-Control': 'no-cache' });
    }

    if (rest === 'index.m3u8' && item.hls) {
      const body = item.hls.playlist();
      res.writeHead(200, { ...CORS, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }

    const seg = rest.match(/^seg\/(\d+)\.ts$/);
    if (seg && item.hls) {
      const file = await item.hls.getSegment(parseInt(seg[1], 10));
      return this.sendFile(req, res, file, 'video/mp2t');
    }

    const sub = rest.match(/^sub\/(\d+)\.(vtt|srt)$/);
    if (sub && item.subs && item.subs.has(+sub[1])) {
      const vtt = await item.subs.get(+sub[1])();
      const srt = sub[2] === 'srt';
      const body = srt ? require('./media').vttToSrt(vtt) : vtt;
      res.writeHead(200, { ...CORS, 'Content-Type': srt ? 'text/srt; charset=utf-8' : 'text/vtt; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }

    res.writeHead(404, CORS);
    res.end();
  }

  async sendFile(req, res, file, type, extra) {
    const live = this.streams.get(file);
    const size = live ? live.length : (await fs.promises.stat(file)).size;
    const headers = { ...CORS, 'Content-Type': type, 'Accept-Ranges': 'bytes', ...(extra || {}) };
    const range = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/);
    let start = 0, end = size - 1, status = 200;
    if (range) {
      if (range[1] === '' && range[2] !== '') { start = Math.max(0, size - parseInt(range[2], 10)); }
      else { start = parseInt(range[1] || '0', 10); if (range[2]) end = Math.min(end, parseInt(range[2], 10)); }
      if (start > end || start >= size) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = Math.max(0, end - start + 1);
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();
    const stream = live ? live.open(start, end) : fs.createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  }

  stop() { clearTimeout(this.claimTimer); try { this.server.close(); } catch (_) {} try { if (this.extra) this.extra.close(); } catch (_) {} }
}

// Alege adresa IP a PC-ului din aceeași subrețea cu televizorul.
function localAddressFor(deviceAddress) {
  const ifaces = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal);
  const toInt = (ip) => ip.split('.').reduce((a, b) => (a << 8) + (+b), 0) >>> 0;
  if (deviceAddress) {
    const dev = toInt(deviceAddress);
    for (const i of ifaces) {
      const mask = toInt(i.netmask);
      if ((toInt(i.address) & mask) === (dev & mask)) return i.address;
    }
  }
  const lan = ifaces.find((i) => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(i.address));
  return (lan || ifaces[0] || { address: '127.0.0.1' }).address;
}

module.exports = { MediaServer, localAddressFor };
