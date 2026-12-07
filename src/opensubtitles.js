// Client pentru API-ul REST OpenSubtitles.com (v1): căutare după hash și nume, descărcare.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { tr } = require('./renderer/i18n');

const API = 'https://api.opensubtitles.com/api/v1';

// Hash-ul OpenSubtitles: mărimea fișierului + suma cuvintelor de 64 biți din primii și ultimii 64 KB.
async function movieHash(file) {
  const CHUNK = 65536;
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size < CHUNK * 2) return null;
    const buf = Buffer.alloc(CHUNK * 2);
    await fh.read(buf, 0, CHUNK, 0);
    await fh.read(buf, CHUNK, CHUNK, size - CHUNK);
    let sum = BigInt(size);
    for (let i = 0; i < buf.length; i += 8) sum += buf.readBigUInt64LE(i);
    return (sum & 0xffffffffffffffffn).toString(16).padStart(16, '0');
  } finally {
    await fh.close();
  }
}

// „The.Show.S02E05.1080p.WEB.x264.mkv” → { query: "The Show", season: 2, episode: 5 }
function parseName(file) {
  let name = path.basename(file, path.extname(file)).replace(/[._]+/g, ' ');
  const out = {};
  const se = name.match(/\bS(\d{1,2})\s?E(\d{1,3})\b/i) || name.match(/\b(\d{1,2})x(\d{2,3})\b/);
  if (se) { out.season = +se[1]; out.episode = +se[2]; name = name.slice(0, se.index); }
  const yr = name.match(/[\s(\[]((?:19|20)\d{2})(?:[\s)\]]|$)/);
  if (yr && yr.index > 0) { out.year = +yr[1]; name = name.slice(0, yr.index); }
  name = name.replace(/\b(2160p|1080p|720p|480p|bluray|blu-ray|brrip|bdrip|web-?dl|webrip|web|hdtv|x264|x265|h264|h265|hevc|dvdrip|xvid|remux|hdr|proper|repack)\b.*$/i, '');
  out.query = name.replace(/\s+/g, ' ').replace(/[-\s]+$/, '').trim();
  return out;
}

// Cheia aplicației, pusă la compilare de scripts/os-key.js (nu e în git). E doar acoperită, nu secretă:
// orice aplicație instalată poate fi desfăcută. Fără ea, utilizatorul își pune cheia lui în Setări.
function builtinKey() {
  try { return Buffer.from(require('./os-key'), 'base64').reverse().toString('utf8').trim(); } catch (_) { return ''; }
}

class OpenSubtitles {
  // store: Store; secret: { encrypt(str) -> str, decrypt(str) -> str }
  constructor(store, secret, version) {
    this.store = store;
    this.secret = secret;
    this.userAgent = `Trully v${version}`;
  }

  get apiKey() { return builtinKey() || (this.store.settings.osApiKey || '').trim(); }
  get token() {
    const t = this.store.settings.osToken;
    try { return t ? this.secret.decrypt(t) : null; } catch (_) { return null; }
  }
  get base() { return this.store.settings.osBaseUrl ? `https://${this.store.settings.osBaseUrl}/api/v1` : API; }

  status() {
    const s = this.store.settings;
    return { builtinKey: !!builtinKey(), hasKey: !!this.apiKey, user: this.token ? s.osUser : null, remaining: s.osRemaining ?? null, languages: s.subLanguages };
  }

  async request(method, url, body, auth = true) {
    if (!this.apiKey) throw new Error(tr("Lipsește cheia API OpenSubtitles (Setări → OpenSubtitles)."));
    const headers = { 'Api-Key': this.apiKey, 'User-Agent': this.userAgent, Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    const token = auth && this.token;
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { /* nu e JSON */ }
    if (!res.ok) {
      const msg = (data && (data.message || (data.errors && data.errors.join(', ')))) || `${res.status} ${res.statusText}`;
      if (res.status === 401 && token) this.forgetLogin();
      const err = new Error(friendly(res.status, msg));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async login(username, password) {
    const data = await this.request('POST', API + '/login', { username, password }, false);
    this.store.setSettings({
      osToken: this.secret.encrypt(data.token), osUser: (data.user && data.user.username) || username,
      osBaseUrl: data.base_url || null, osRemaining: data.user ? data.user.allowed_downloads : null,
    });
    return this.status();
  }

  forgetLogin() {
    this.store.setSettings({ osToken: null, osUser: null, osBaseUrl: null, osRemaining: null });
  }

  async logout() {
    try { if (this.token) await this.request('DELETE', this.base + '/logout'); } catch (_) {}
    this.forgetLogin();
    return this.status();
  }

  async search({ file, query, languages }) {
    const parsed = file ? parseName(file) : {};
    const params = {};
    // ordinea preferată de utilizator (pentru sortarea rezultatelor); API-ul vrea lista sortată
    const order = (languages || this.store.settings.subLanguages || 'ro,en').toLowerCase().split(/[\s,]+/).filter(Boolean);
    const langs = [...order].sort().join(',');
    if (langs) params.languages = langs;
    const q = (query != null ? query : parsed.query || '').trim();
    if (q) params.query = q.toLowerCase();
    if (parsed.season != null) params.season_number = parsed.season;
    if (parsed.episode != null) params.episode_number = parsed.episode;
    if (parsed.year && query == null) params.year = parsed.year;
    let hash = null;
    if (file) { try { hash = await movieHash(file); } catch (_) {} }
    if (hash) params.moviehash = hash;

    // API-ul cere parametrii sortați alfabetic și cu litere mici, altfel răspunde cu redirect.
    const qs = Object.keys(params).sort()
      .map((k) => `${k}=${encodeURIComponent(String(params[k]).toLowerCase())}`).join('&');
    const data = await this.request('GET', `${this.base}/subtitles?${qs}`);
    const items = (data.data || []).map((d) => {
      const a = d.attributes || {};
      const f = (a.files || [])[0] || {};
      const fd = a.feature_details || {};
      return {
        fileId: f.file_id, fileName: f.file_name || '', parts: (a.files || []).length,
        language: a.language || '', release: a.release || f.file_name || '',
        downloads: a.download_count || 0, hashMatch: !!a.moviehash_match,
        hearingImpaired: !!a.hearing_impaired, machine: !!(a.machine_translated || a.ai_translated),
        trusted: !!a.from_trusted, fps: a.fps || null,
        title: [fd.movie_name || fd.title, fd.year].filter(Boolean).join(' ') || '',
      };
    }).filter((x) => x.fileId);
    // Potrivirile exacte (după hash) primele, apoi limba preferată, apoi descărcările.
    // API-ul scrie regiunea cu litere mari (pt-BR), Setările cu mici; o limbă nealeasă vine la urmă.
    const rank = (l) => { const i = order.indexOf(String(l).toLowerCase()); return i < 0 ? order.length : i; };
    items.sort((a, b) => (b.hashMatch - a.hashMatch) || (rank(a.language) - rank(b.language)) || (b.downloads - a.downloads));
    return { items, query: q, hash, parsed };
  }

  async download({ fileId, videoFile, language }) {
    const data = await this.request('POST', this.base + '/download', { file_id: fileId });
    if (data.remaining != null) this.store.setSettings({ osRemaining: data.remaining });
    if (!data.link) throw new Error(data.message || tr("OpenSubtitles nu a dat un link de descărcare."));
    const res = await fetch(data.link, { headers: { 'User-Agent': this.userAgent }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(tr("Descărcarea a eșuat ({})", res.status));
    const buf = Buffer.from(await res.arrayBuffer());
    const ext = (path.extname(data.file_name || '') || '.srt').toLowerCase();
    return { buffer: buf, ext, remaining: data.remaining, language };
  }
}

function friendly(status, msg) {
  if (status === 401) return tr("OpenSubtitles: autentificare respinsă (cheie API sau parolă greșită).");
  if (status === 403) return tr("OpenSubtitles: cheia API nu e validă.");
  if (status === 406 || /download/i.test(msg) && /limit|quota|allowed/i.test(msg)) return tr("OpenSubtitles: ai atins limita de descărcări pentru azi. ") + msg;
  if (status === 429) return tr("OpenSubtitles: prea multe cereri, mai încearcă peste câteva secunde.");
  return 'OpenSubtitles: ' + msg;
}

// Salvează lângă film (ca Trully să o găsească singur data viitoare); dacă nu se poate, în folderul aplicației.
async function saveNextToVideo(videoFile, language, ext, buffer, fallbackDir) {
  const base = path.basename(videoFile, path.extname(videoFile));
  const tryDirs = [path.dirname(videoFile), fallbackDir];
  for (const dir of tryDirs) {
    try {
      await fsp.mkdir(dir, { recursive: true });
      let target = path.join(dir, `${base}.${language || 'sub'}${ext}`);
      for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${base}.${language || 'sub'}.${i}${ext}`);
      await fsp.writeFile(target, buffer);
      return target;
    } catch (_) { /* încercăm următorul folder */ }
  }
  throw new Error('Nu pot salva subtitrarea.');
}

module.exports = { OpenSubtitles, movieHash, parseName, saveNextToVideo };
