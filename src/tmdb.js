// Imagini, descrieri și titluri de episoade de la TMDB (themoviedb.org).
// Cheia (API v3 sau tokenul de citire v4) o face utilizatorul în contul lui TMDB.
// Rezultatele se păstrează pe disc (tmdb.json + imaginile în tmdb-images), ca să nu întrebăm de două ori.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/w780';
const RETRY_EMPTY = 14 * 864e5; // un titlu negăsit îl mai căutăm după 2 săptămâni

class Tmdb {
  constructor({ dir, getKey, getLanguage, log }) {
    this.dir = dir;
    this.getKey = getKey;
    this.getLanguage = getLanguage;
    this.log = log || (() => {});
    this.file = path.join(dir, 'tmdb.json');
    this.imgDir = path.join(dir, 'tmdb-images');
    try { this.cache = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { this.cache = {}; }
    for (const k of ['movies', 'tv', 'seasons']) this.cache[k] ||= {};
    this.saveTimer = null;
  }

  get enabled() { return !!(this.getKey() || '').trim(); }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      fsp.writeFile(this.file, JSON.stringify(this.cache)).catch((e) => this.log('tmdb: ' + e.message));
    }, 1000);
  }

  lang() { return this.getLanguage() === 'en' ? 'en-US' : 'ro-RO'; }

  async get(pathname, params = {}) {
    const key = (this.getKey() || '').trim();
    const url = new URL(API + pathname);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
    const headers = { Accept: 'application/json' };
    // tokenul v4 e lung (JWT); cheia v3 are 32 de caractere
    if (key.length > 40) headers.Authorization = 'Bearer ' + key;
    else url.searchParams.set('api_key', key);
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      if (res.status === 429 && attempt < 3) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
      if (res.status === 401) throw Object.assign(new Error('cheie TMDB invalidă'), { code: 'BAD_KEY' });
      if (!res.ok) throw new Error('TMDB ' + res.status);
      return res.json();
    }
  }

  // verifică cheia (pentru Setări)
  async check() {
    await this.get('/configuration');
    return true;
  }

  async image(p) {
    if (!p) return null;
    const id = crypto.createHash('sha1').update(p).digest('hex').slice(0, 16);
    const file = path.join(this.imgDir, id + '.jpg');
    if (!fs.existsSync(file)) {
      const res = await fetch(IMG + p, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) return null;
      await fsp.mkdir(this.imgDir, { recursive: true });
      await fsp.writeFile(file, Buffer.from(await res.arrayBuffer()));
    }
    return id;
  }

  imagePath(id) {
    if (!/^[0-9a-f]{16}$/.test(id || '')) return null;
    const f = path.join(this.imgDir, id + '.jpg');
    return fs.existsSync(f) ? f : null;
  }

  fresh(entry) { return entry && (entry.id || Date.now() - (entry.at || 0) < RETRY_EMPTY); }

  async movie(title, year) {
    const key = `${title.toLowerCase()}|${year || ''}|${this.lang()}`;
    if (this.fresh(this.cache.movies[key])) return this.cache.movies[key];
    const search = async (withYear) => (await this.get('/search/movie', { query: title, year: withYear ? year : null, language: this.lang(), include_adult: 'false' })).results || [];
    let results = await search(!!year);
    if (!results.length && year) results = await search(false);
    const m = results[0];
    const out = m ? {
      id: m.id, title: m.title, original: m.original_title, overview: m.overview || '',
      year: (m.release_date || '').slice(0, 4), rating: m.vote_average || null,
      image: await this.image(m.backdrop_path || m.poster_path).catch(() => null), at: Date.now(),
    } : { at: Date.now() };
    this.cache.movies[key] = out;
    this.save();
    return out;
  }

  async show(name) {
    const key = `${name.toLowerCase()}|${this.lang()}`;
    if (this.fresh(this.cache.tv[key])) return this.cache.tv[key];
    const results = (await this.get('/search/tv', { query: name, language: this.lang() })).results || [];
    const s = results[0];
    const out = s ? {
      id: s.id, title: s.name, overview: s.overview || '', year: (s.first_air_date || '').slice(0, 4),
      image: await this.image(s.backdrop_path || s.poster_path).catch(() => null), at: Date.now(),
    } : { at: Date.now() };
    this.cache.tv[key] = out;
    this.save();
    return out;
  }

  async season(showId, n) {
    const key = `${showId}|${n}|${this.lang()}`;
    if (this.fresh(this.cache.seasons[key])) return this.cache.seasons[key];
    let data;
    try { data = await this.get(`/tv/${showId}/season/${n}`, { language: this.lang() }); } catch (e) {
      if (e.code === 'BAD_KEY') throw e;
      data = null;
    }
    const out = data ? {
      id: data.id, at: Date.now(),
      episodes: Object.fromEntries((data.episodes || []).map((e) => [e.episode_number, { title: e.name || '', overview: e.overview || '' }])),
    } : { at: Date.now() };
    this.cache.seasons[key] = out;
    this.save();
    return out;
  }

  // Ce știm deja (fără rețea), pentru vederea bibliotecii.
  cachedMovie(title, year) { const e = this.cache.movies[`${title.toLowerCase()}|${year || ''}|${this.lang()}`]; return e && e.id ? e : null; }
  cachedShow(name) { const e = this.cache.tv[`${name.toLowerCase()}|${this.lang()}`]; return e && e.id ? e : null; }
  cachedEpisode(showId, season, episode) {
    const s = this.cache.seasons[`${showId}|${season}|${this.lang()}`];
    return s && s.episodes ? s.episodes[episode] || null : null;
  }
}

module.exports = { Tmdb };
