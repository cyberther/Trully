// Servere media de acasă: Jellyfin și Plex. Trully le citește lista de filme și episoade și le redă
// ca pe fișierele de pe disc: fiecare film primește o „cale” proprie (trully:\jellyfin\<sursă>\<id>\<nume>),
// iar conținutul se citește prin HTTP, pe bucăți (Range), cât îl cere televizorul sau FFmpeg.
// Tokenurile se păstrează criptate (DPAPI, contul Windows); parolele nu se păstrează deloc.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const dgram = require('dgram');
const crypto = require('crypto');
const { PassThrough } = require('stream');

const PREFIX = 'trully:\\';
const isRemote = (file) => typeof file === 'string' && file.startsWith(PREFIX);
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'video';
const pad = (n) => String(n || 0).padStart(2, '0');

// numele „de fișier” din care biblioteca recunoaște serialul, sezonul și episodul (sau filmul și anul)
function displayName(it) {
  const ext = (it.container || 'mkv').split(',')[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '') || 'mkv';
  if (it.kind === 'episode') return safeName(`${it.series} S${pad(it.season)}E${pad(it.episode)} ${it.title || ''}`) + '.' + ext;
  return safeName(it.year ? `${it.title} (${it.year})` : it.title) + '.' + ext;
}

// o cerere JSON, cu limită de timp
function getJson(url, { method = 'GET', headers = {}, body, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const data = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = mod.request(u, {
      method, timeout,
      headers: { Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers },
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; if (buf.length > 200 * 1024 * 1024) req.destroy(new Error('prea mare')); });
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) return reject(Object.assign(new Error('unauthorized'), { code: 'AUTH' }));
        if (res.statusCode >= 400) return reject(Object.assign(new Error('HTTP ' + res.statusCode), { code: 'HTTP', status: res.statusCode }));
        try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(Object.assign(new Error('răspuns necunoscut'), { code: 'BADJSON' })); }
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// conținutul de la start la end (inclusiv), ca flux; urmează o redirecționare
function rangeStream(url, start, end, headers = {}) {
  const out = new PassThrough();
  const go = (target, hops) => {
    const u = new URL(target);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers: { ...headers, Range: `bytes=${start}-${end}` }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 4) { res.resume(); return go(new URL(res.headers.location, u).href, hops + 1); }
      if (res.statusCode >= 400) { res.resume(); return out.destroy(new Error('HTTP ' + res.statusCode)); }
      // serverul a ignorat Range și trimite tot: sărim peste început
      // serverul a trimis tot fișierul (200): sărim peste început și ne oprim la end
      if (res.statusCode === 200) {
        let skip = start;
        let left = end - start + 1;
        res.on('data', (c) => {
          if (left <= 0) return;
          if (skip >= c.length) { skip -= c.length; return; }
          let part = skip ? c.subarray(skip) : c;
          skip = 0;
          if (part.length > left) part = part.subarray(0, left);
          left -= part.length;
          if (!out.write(part)) res.pause();
          if (left <= 0) { out.end(); req.destroy(); }
        });
        out.on('drain', () => res.resume());
        res.on('end', () => out.end());
      } else res.pipe(out);
      res.on('error', (e) => out.destroy(e));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => out.destroy(e));
    out.on('close', () => req.destroy());
  };
  go(url, 0);
  return out;
}

// lungimea și dacă serverul răspunde (o cerere de un octet)
function probeLength(url, headers = {}, timeout = 5000, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers: { ...headers, Range: 'bytes=0-0' }, timeout }, (res) => {
      // ne trebuie doar antetul: un server care ignoră Range ar trimite tot filmul, pe care l-am citi degeaba
      res.on('error', () => {});
      res.destroy();
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (hops >= 4) return reject(Object.assign(new Error('prea multe redirecționări'), { code: 'HTTP' }));
        return probeLength(new URL(res.headers.location, u).href, headers, timeout, hops + 1).then(resolve, reject);
      }
      if (res.statusCode === 401 || res.statusCode === 403) return reject(Object.assign(new Error('unauthorized'), { code: 'AUTH' }));
      if (res.statusCode >= 400) return reject(Object.assign(new Error('HTTP ' + res.statusCode), { code: 'HTTP' }));
      const range = /\/(\d+)\s*$/.exec(res.headers['content-range'] || '');
      resolve(range ? +range[1] : +(res.headers['content-length'] || 0));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
  });
}

const normUrl = (u) => {
  let s = String(u || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  const parsed = new URL(s);
  if (!parsed.port && parsed.protocol === 'http:' && !/plex\.direct$/i.test(parsed.hostname)) parsed.port = '8096';
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
};

// ---------- Jellyfin ----------
const Jellyfin = {
  auth(deviceId, version, token) {
    return `MediaBrowser Client="Trully", Device="Trully PC", DeviceId="${deviceId}", Version="${version}"` + (token ? `, Token="${token}"` : '');
  },
  async login(url, user, pass, deviceId, version) {
    const info = await getJson(url + '/System/Info/Public', { timeout: 6000 });
    const r = await getJson(url + '/Users/AuthenticateByName', {
      method: 'POST', body: { Username: user, Pw: pass || '' }, headers: { Authorization: this.auth(deviceId, version) },
    });
    return { token: r.AccessToken, userId: r.User && r.User.Id, name: info.ServerName || 'Jellyfin', serverId: info.Id };
  },
  async items(src, token, deviceId, version) {
    const headers = { Authorization: this.auth(deviceId, version, token) };
    const q = 'Recursive=true&IncludeItemTypes=Movie,Episode&Fields=MediaSources,ProviderIds&EnableImages=false&EnableTotalRecordCount=false';
    let r;
    try { r = await getJson(`${src.url}/Items?userId=${src.userId}&${q}`, { headers, timeout: 120000 }); }
    catch (e) { if (e.code === 'AUTH') throw e; r = await getJson(`${src.url}/Users/${src.userId}/Items?${q}`, { headers, timeout: 120000 }); }
    return (r.Items || []).filter((it) => it.MediaType === 'Video' || it.Type === 'Movie' || it.Type === 'Episode').map((it) => {
      const ms = (it.MediaSources || [])[0] || {};
      return {
        id: it.Id,
        kind: it.Type === 'Episode' ? 'episode' : 'movie',
        title: it.Name, year: it.ProductionYear || null,
        series: it.SeriesName, season: it.ParentIndexNumber, episode: it.IndexNumber,
        container: ms.Container || it.Container, size: ms.Size || 0,
        duration: it.RunTimeTicks ? Math.round(it.RunTimeTicks / 1e7) : null,
        watched: !!(it.UserData && it.UserData.Played),
      };
    }).filter((it) => it.kind === 'movie' || (it.series && it.season != null && it.episode != null));
  },
  streamUrl(src, id, token) { return `${src.url}/Videos/${encodeURIComponent(id)}/stream?static=true&api_key=${encodeURIComponent(token)}`; },
  // Jellyfin răspunde la „who is JellyfinServer?” pe UDP 7359
  discover(ms = 2500) {
    return new Promise((resolve) => {
      const found = new Map();
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('message', (msg) => {
        try { const j = JSON.parse(msg.toString()); if (j.Address) found.set(j.Id || j.Address, { kind: 'jellyfin', name: j.Name || 'Jellyfin', url: j.Address.replace(/\/+$/, '') }); } catch (_) {}
      });
      sock.on('error', () => {});
      sock.bind(0, () => {
        try { sock.setBroadcast(true); sock.send('who is JellyfinServer?', 7359, '255.255.255.255'); } catch (_) {}
      });
      setTimeout(() => { try { sock.close(); } catch (_) {} resolve([...found.values()]); }, ms);
    });
  },
};

// ---------- Plex ----------
const PLEX_TV = 'https://plex.tv/api/v2';
const Plex = {
  headers(clientId, version, token) {
    return { 'X-Plex-Product': 'Trully', 'X-Plex-Version': version, 'X-Plex-Client-Identifier': clientId, 'X-Plex-Platform': 'Windows', 'X-Plex-Device-Name': 'Trully', ...(token ? { 'X-Plex-Token': token } : {}) };
  },
  // conectarea cu contul Plex: un cod pe care îl confirmi în browser (Trully nu vede parola)
  async startPin(clientId, version) {
    const r = await getJson(PLEX_TV + '/pins?strong=true', { method: 'POST', headers: this.headers(clientId, version) });
    const url = 'https://app.plex.tv/auth#?' + new URLSearchParams({ clientID: clientId, code: r.code, 'context[device][product]': 'Trully' }).toString();
    return { id: r.id, url };
  },
  async checkPin(clientId, version, id) {
    const r = await getJson(`${PLEX_TV}/pins/${encodeURIComponent(id)}`, { headers: this.headers(clientId, version) });
    return r.authToken || null;
  },
  // serverele contului: alegem pentru fiecare prima adresă care răspunde (întâi cele din casă)
  async servers(clientId, version, userToken) {
    const list = await getJson(PLEX_TV + '/resources?includeHttps=1&includeRelay=0', { headers: this.headers(clientId, version, userToken) });
    const out = [];
    for (const r of list || []) {
      if (!String(r.provides || '').includes('server')) continue;
      const conns = (r.connections || []).filter((c) => !c.relay).sort((a, b) => (b.local - a.local));
      let url = null;
      for (const c of conns) {
        try { await getJson(c.uri + '/identity', { headers: this.headers(clientId, version, r.accessToken), timeout: 3500 }); url = c.uri; break; } catch (_) {}
      }
      out.push({ kind: 'plex', name: r.name, url, token: r.accessToken, machineId: r.clientIdentifier, reachable: !!url });
    }
    return out;
  },
  async items(src, token, clientId, version) {
    const headers = this.headers(clientId, version, token);
    const sections = await getJson(src.url + '/library/sections', { headers });
    const out = [];
    for (const d of (sections.MediaContainer && sections.MediaContainer.Directory) || []) {
      if (d.type !== 'movie' && d.type !== 'show') continue;
      const type = d.type === 'movie' ? 1 : 4;
      const r = await getJson(`${src.url}/library/sections/${d.key}/all?type=${type}`, { headers, timeout: 120000 });
      for (const m of (r.MediaContainer && r.MediaContainer.Metadata) || []) {
        const media = (m.Media || [])[0] || {};
        const part = (media.Part || [])[0];
        if (!part || !part.key) continue;
        out.push({
          id: m.ratingKey + ':' + part.id, part: part.key,
          kind: type === 4 ? 'episode' : 'movie',
          title: m.title, year: m.year || null,
          series: m.grandparentTitle, season: m.parentIndex, episode: m.index,
          container: part.container || media.container, size: part.size || 0,
          duration: m.duration ? Math.round(m.duration / 1000) : null,
          watched: (m.viewCount || 0) > 0,
        });
      }
    }
    return out.filter((it) => it.kind === 'movie' || (it.series && it.season != null && it.episode != null));
  },
  streamUrl(src, item, token) { return `${src.url}${item.part}${item.part.includes('?') ? '&' : '?'}X-Plex-Token=${encodeURIComponent(token)}`; },
  // serverele Plex din casă (GDM: multicast pe 32414)
  discover(ms = 2500) {
    return new Promise((resolve) => {
      const found = new Map();
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('message', (msg, rinfo) => {
        const text = msg.toString();
        const name = /Name:\s*(.+)/i.exec(text);
        const port = /Port:\s*(\d+)/i.exec(text);
        if (/Content-Type:\s*plex\/media-server/i.test(text) || port) {
          found.set(rinfo.address, { kind: 'plex', name: name ? name[1].trim() : 'Plex', url: `http://${rinfo.address}:${port ? port[1] : 32400}` });
        }
      });
      sock.on('error', () => {});
      sock.bind(0, () => {
        try { sock.setBroadcast(true); sock.send('M-SEARCH * HTTP/1.1\r\n\r\n', 32414, '239.0.0.250'); sock.send('M-SEARCH * HTTP/1.1\r\n\r\n', 32414, '255.255.255.255'); } catch (_) {}
      });
      setTimeout(() => { try { sock.close(); } catch (_) {} resolve([...found.values()]); }, ms);
    });
  },
};

// ---------- sursele ----------
class MediaServers {
  // secret: { encrypt, decrypt }; version: versiunea Trully
  constructor({ dir, secret, version, log }) {
    this.file = path.join(dir, 'media-servers.json');
    this.secret = secret;
    this.version = version;
    this.log = log || (() => {});
    this.state = {}; // sursă → ok | offline | denied | checking
    this.urls = new Map(); // cale → adresa de redare (cu token)
    this.pins = new Map();
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { this.data = {}; }
    if (!this.data.sources) this.data.sources = [];
    if (!this.data.clientId) { this.data.clientId = crypto.randomBytes(12).toString('hex'); this.save(); }
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }

  get sources() { return this.data.sources; }
  token(src) { try { return this.secret.decrypt(src.tokenEnc); } catch (_) { return null; } }

  // toate filmele și episoadele cunoscute (din ultima citire), pentru bibliotecă
  files() {
    const out = [];
    for (const s of this.sources) for (const it of s.items || []) out.push({ file: it.file, duration: it.duration, watched: it.watched });
    return out;
  }

  view() {
    return this.sources.map((s) => ({ id: s.id, kind: s.kind, name: s.name, url: s.url, count: (s.items || []).length, state: this.state[s.id] || 'checking' }));
  }

  available(file) {
    const s = this.sourceOf(file);
    return !!s && this.state[s.id] === 'ok';
  }

  sourceOf(file) {
    if (!isRemote(file)) return null;
    const id = file.slice(PREFIX.length).split('\\')[1];
    return this.sources.find((s) => s.id === id) || null;
  }

  itemOf(file) {
    const s = this.sourceOf(file);
    return s ? { src: s, item: (s.items || []).find((it) => it.file === file) } : null;
  }

  add(src, token) {
    const existing = this.sources.find((s) => s.kind === src.kind && s.url === src.url && (s.userId || '') === (src.userId || ''));
    const s = existing || { id: crypto.randomBytes(5).toString('hex'), items: [] };
    Object.assign(s, src, { tokenEnc: this.secret.encrypt(token) });
    if (!existing) this.sources.push(s);
    this.save();
    return s;
  }

  remove(id) {
    this.data.sources = this.sources.filter((s) => s.id !== id);
    delete this.state[id];
    this.save();
  }

  async loginJellyfin(url, user, pass) {
    url = normUrl(url);
    const deviceId = this.data.clientId;
    const r = await Jellyfin.login(url, user, pass, deviceId, this.version);
    if (!r.token || !r.userId) throw Object.assign(new Error('unauthorized'), { code: 'AUTH' });
    const s = this.add({ kind: 'jellyfin', url, userId: r.userId, name: r.name, user }, r.token);
    await this.sync(s);
    return s;
  }

  async startPlex() { return Plex.startPin(this.data.clientId, this.version); }

  // după ce ai confirmat în browser: adăugăm toate serverele contului care răspund
  async finishPlex(pinId) {
    const token = await Plex.checkPin(this.data.clientId, this.version, pinId);
    if (!token) return null;
    const servers = await Plex.servers(this.data.clientId, this.version, token);
    const added = [];
    for (const srv of servers.filter((x) => x.url)) {
      const s = this.add({ kind: 'plex', url: srv.url, name: srv.name, machineId: srv.machineId }, srv.token);
      added.push(s);
      await this.sync(s).catch(() => {});
    }
    return { added, unreachable: servers.filter((x) => !x.url).map((x) => x.name) };
  }

  async discover() {
    const [j, p] = await Promise.all([Jellyfin.discover(), Plex.discover()]);
    return [...j, ...p];
  }

  // citește din nou lista unei surse; true = s-a schimbat
  async sync(s) {
    const token = this.token(s);
    if (!token) { this.state[s.id] = 'denied'; return false; }
    let items;
    try {
      items = s.kind === 'jellyfin'
        ? await Jellyfin.items(s, token, this.data.clientId, this.version)
        : await Plex.items(s, token, this.data.clientId, this.version);
    } catch (e) {
      this.state[s.id] = e.code === 'AUTH' ? 'denied' : 'offline';
      return false;
    }
    this.state[s.id] = 'ok';
    const next = items.map((it) => ({ ...it, file: PREFIX + s.kind + '\\' + s.id + '\\' + safeName(it.id) + '\\' + displayName(it) }));
    const changed = JSON.stringify(next) !== JSON.stringify(s.items || []);
    if (changed) { s.items = next; s.syncedAt = Date.now(); this.save(); }
    return changed;
  }

  async syncAll() {
    let changed = false;
    for (const s of this.sources) changed = (await this.sync(s)) || changed;
    return changed;
  }

  // adresa de unde se citește filmul (cu tokenul în ea; nu iese din Trully)
  streamUrl(file) {
    const x = this.itemOf(file);
    if (!x || !x.item) return null;
    const token = this.token(x.src);
    return x.src.kind === 'jellyfin' ? Jellyfin.streamUrl(x.src, x.item.id, token) : Plex.streamUrl(x.src, x.item, token);
  }

  // înainte de redare: serverul răspunde? cât de mare e filmul? → { length, open(start, end) }
  async source(file) {
    const url = this.streamUrl(file);
    if (!url) throw Object.assign(new Error('missing'), { code: 'MISSING' });
    const x = this.itemOf(file);
    let length;
    try { length = await probeLength(url); this.state[x.src.id] = 'ok'; }
    catch (e) { this.state[x.src.id] = e.code === 'AUTH' ? 'denied' : 'offline'; throw e; }
    if (!length) length = x.item.size;
    return { name: x.src.name, length, open: (start, end) => rangeStream(url, start, end) };
  }
}

module.exports = { MediaServers, isRemote, normUrl };
