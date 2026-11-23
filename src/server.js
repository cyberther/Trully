// Server HTTP local din care Chromecast-ul citește filmul, segmentele HLS și subtitrările.
const http = require('http');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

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

  start() {
    this.server = http.createServer((req, res) => this.handle(req, res).catch((e) => {
      this.log('eroare server: ' + e.message);
      if (!res.headersSent) res.writeHead(500, CORS);
      res.end();
    }));
    return new Promise((resolve) => this.server.listen(0, '0.0.0.0', () => {
      this.port = this.server.address().port;
      resolve(this.port);
    }));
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
  }

  urlFor(deviceAddress, token, rest, localAddress = localAddressFor(deviceAddress)) {
    return `http://${localAddress}:${this.port}/v/${token}/${rest}`;
  }

  async handle(req, res) {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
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

    if (rest === 'file') return this.sendFile(req, res, item.file, item.contentType);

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

    const sub = rest.match(/^sub\/(\d+)\.vtt$/);
    if (sub && item.subs && item.subs.has(+sub[1])) {
      const vtt = await item.subs.get(+sub[1])();
      res.writeHead(200, { ...CORS, 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : vtt);
    }

    res.writeHead(404, CORS);
    res.end();
  }

  async sendFile(req, res, file, type) {
    const live = this.streams.get(file);
    const size = live ? live.length : (await fs.promises.stat(file)).size;
    const headers = { ...CORS, 'Content-Type': type, 'Accept-Ranges': 'bytes' };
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
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    const stream = live ? live.open(start, end) : fs.createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  }

  stop() { try { this.server.close(); } catch (_) {} }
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
