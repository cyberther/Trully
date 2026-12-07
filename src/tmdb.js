// Imagini, descrieri și titluri de episoade de la TMDB (themoviedb.org).
// Cheia (API v3 sau tokenul de citire v4) o face utilizatorul în contul lui TMDB.
// Rezultatele se păstrează pe disc (tmdb.json + imaginile în tmdb-images), ca să nu întrebăm de două ori.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const RETRY_EMPTY = 14 * 864e5; // un titlu negăsit îl mai căutăm după 2 săptămâni
const V = 2; // intrările mai vechi (fără poster, note, genuri) se reîmprospătează o dată
const STILL = /^\/[A-Za-z0-9_-]+\.(jpg|png)$/;

class Tmdb {
  constructor({ dir, getKey, getLanguage, log }) {
    this.dir = dir;
    this.getKey = getKey;
    this.getLanguage = getLanguage;
    this.log = log || (() => {});
    this.file = path.join(dir, 'tmdb.json');
    this.imgDir = path.join(dir, 'tmdb-images');
    try { this.cache = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { this.cache = {}; }
    for (const k of ['movies', 'tv', 'seasons', 'genres', 'overrides']) this.cache[k] ||= {};
    this.saveTimer = null;
  }

  get enabled() { return !!(this.getKey() || '').trim(); }

  // Scriem întâi un fișier temporar, apoi îl redenumim: o oprire în timpul scrierii nu strică tmdb.json
  // (cu alegerile făcute la „Nu e filmul ăsta”).
  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const tmp = this.file + '.tmp';
      fsp.writeFile(tmp, JSON.stringify(this.cache)).then(() => fsp.rename(tmp, this.file))
        .catch((e) => this.log('tmdb: ' + e.message));
    }, 1000);
  }

  // la ieșire: ce aștepta salvarea ajunge pe disc acum
  flush() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const tmp = this.file + '.tmp';
    try { fs.writeFileSync(tmp, JSON.stringify(this.cache)); fs.renameSync(tmp, this.file); } catch (e) { this.log('tmdb: ' + e.message); }
  }

  lang() { return { en: 'en-US', fr: 'fr-FR', it: 'it-IT', es: 'es-ES', ja: 'ja-JP' }[this.getLanguage()] || 'ro-RO'; }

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
      if (!res.ok) throw Object.assign(new Error('TMDB ' + res.status), { status: res.status });
      return res.json();
    }
  }

  // verifică cheia (pentru Setări)
  async check() {
    await this.get('/configuration');
    return true;
  }

  // w780 = imaginea lată (ca înainte, aceleași id-uri); posterele și cadrele din episoade sunt mai mici
  async image(p, size = 'w780') {
    if (!p) return null;
    const id = crypto.createHash('sha1').update(size === 'w780' ? p : size + p).digest('hex').slice(0, 16);
    const file = path.join(this.imgDir, id + '.jpg');
    if (!fs.existsSync(file)) {
      const res = await fetch(IMG + size + p, { signal: AbortSignal.timeout(20000) });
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

  fresh(entry) { return entry && (entry.id ? entry.v === V : Date.now() - (entry.at || 0) < RETRY_EMPTY); }

  movieKey(title, year) { return `${title.toLowerCase()}|${year || ''}|${this.lang()}`; }
  showKey(name) { return `${name.toLowerCase()}|${this.lang()}`; }
  overrideKey(kind, title, year) { return kind === 'tv' ? `tv|${title.toLowerCase()}` : `movie|${title.toLowerCase()}|${year || ''}`; }

  // numele genurilor (TMDB dă doar id-uri la căutare), o dată pe limbă
  async genres(kind) {
    const key = `${kind}|${this.lang()}`;
    if (!this.cache.genres[key]) {
      const r = await this.get(`/genre/${kind}/list`, { language: this.lang() }).catch((e) => { if (e.code === 'BAD_KEY') throw e; return null; });
      if (!r) return {};
      this.cache.genres[key] = Object.fromEntries((r.genres || []).map((g) => [g.id, g.name]));
      this.save();
    }
    return this.cache.genres[key];
  }

  // un rezultat TMDB (din căutare sau după id) -> ce păstrăm
  async entry(kind, m) {
    const known = this.cache.genres[`${kind}|${this.lang()}`] || {};
    const names = m.genres ? m.genres.map((g) => g.name) : (m.genre_ids || []).map((id) => known[id]).filter(Boolean);
    return {
      v: V, id: m.id, kind, title: kind === 'tv' ? m.name : m.title, original: kind === 'tv' ? m.original_name : m.original_title,
      overview: m.overview || '', year: ((kind === 'tv' ? m.first_air_date : m.release_date) || '').slice(0, 4),
      rating: m.vote_average ? Math.round(m.vote_average * 10) / 10 : null, genres: names.slice(0, 3),
      image: await this.image(m.backdrop_path || m.poster_path).catch(() => null),
      poster: await this.image(m.poster_path, 'w342').catch(() => null), at: Date.now(),
    };
  }

  async byId(kind, id) {
    return this.entry(kind, await this.get(`/${kind}/${id}`, { language: this.lang() }));
  }

  async movie(title, year) {
    const key = this.movieKey(title, year);
    const forced = this.cache.overrides[this.overrideKey('movie', title, year)];
    const have = this.cache.movies[key];
    if (this.fresh(have) && (!forced || have.id === forced)) return have;
    let out;
    if (forced) out = await this.byId('movie', forced);
    else {
      await this.genres('movie');
      const search = async (withYear) => (await this.get('/search/movie', { query: title, year: withYear ? year : null, language: this.lang(), include_adult: 'false' })).results || [];
      let results = await search(!!year);
      if (!results.length && year) results = await search(false);
      out = results[0] ? await this.entry('movie', results[0]) : { at: Date.now() };
    }
    this.cache.movies[key] = out;
    this.save();
    return out;
  }

  async show(name) {
    const key = this.showKey(name);
    const forced = this.cache.overrides[this.overrideKey('tv', name)];
    const have = this.cache.tv[key];
    if (this.fresh(have) && (!forced || have.id === forced)) return have;
    let out;
    if (forced) out = await this.byId('tv', forced);
    else {
      await this.genres('tv');
      const results = (await this.get('/search/tv', { query: name, language: this.lang() })).results || [];
      out = results[0] ? await this.entry('tv', results[0]) : { at: Date.now() };
    }
    this.cache.tv[key] = out;
    this.save();
    return out;
  }

  // Pentru „Nu e filmul ăsta”: câteva variante, cu poster mic.
  async search(kind, query) {
    const r = await this.get(`/search/${kind}`, { query, language: this.lang(), include_adult: 'false' });
    return Promise.all((r.results || []).slice(0, 12).map(async (m) => ({
      id: m.id, title: kind === 'tv' ? m.name : m.title, year: ((kind === 'tv' ? m.first_air_date : m.release_date) || '').slice(0, 4),
      overview: m.overview || '', poster: await this.image(m.poster_path, 'w185').catch(() => null),
    })));
  }

  // Alegerea utilizatorului rămâne pentru titlul ăsta (și în celelalte limbi).
  async choose(kind, title, year, id) {
    const out = await this.byId(kind, id);
    this.cache.overrides[this.overrideKey(kind, title, year)] = id;
    if (kind === 'tv') this.cache.tv[this.showKey(title)] = out;
    else this.cache.movies[this.movieKey(title, year)] = out;
    this.save();
    return out;
  }

  // cadrul unui episod, cerut doar când apare pe ecran
  async still(p) {
    if (!STILL.test(p || '')) return null;
    return this.image(p, 'w300');
  }

  needsMovie(title, year) { return !this.fresh(this.cache.movies[this.movieKey(title, year)]); }
  needsShow(name) { return !this.fresh(this.cache.tv[this.showKey(name)]); }
  needsSeason(showId, n) { return !this.fresh(this.cache.seasons[`${showId}|${n}|${this.lang()}`]); }

  async season(showId, n) {
    const key = `${showId}|${n}|${this.lang()}`;
    if (this.fresh(this.cache.seasons[key])) return this.cache.seasons[key];
    // doar „sezonul nu există” (404) se ține minte; fără internet sau cu serverul căzut, încercăm data viitoare
    let data;
    try { data = await this.get(`/tv/${showId}/season/${n}`, { language: this.lang() }); } catch (e) {
      if (e.status !== 404) throw e;
      data = null;
    }
    const out = data ? {
      v: V, id: data.id, at: Date.now(),
      episodes: Object.fromEntries((data.episodes || []).map((e) => [e.episode_number, {
        title: e.name || '', overview: e.overview || '', still: e.still_path || null,
        runtime: e.runtime || null, air: e.air_date || null, rating: e.vote_average ? Math.round(e.vote_average * 10) / 10 : null,
      }])),
    } : { at: Date.now() };
    this.cache.seasons[key] = out;
    this.save();
    return out;
  }

  // Ce știm deja (fără rețea), pentru vederea bibliotecii.
  cachedMovie(title, year) { const e = this.cache.movies[this.movieKey(title, year)]; return e && e.id ? e : null; }
  cachedShow(name) { const e = this.cache.tv[this.showKey(name)]; return e && e.id ? e : null; }
  cachedEpisode(showId, season, episode) {
    const s = this.cache.seasons[`${showId}|${season}|${this.lang()}`];
    return s && s.episodes ? s.episodes[episode] || null : null;
  }
}

module.exports = { Tmdb };
