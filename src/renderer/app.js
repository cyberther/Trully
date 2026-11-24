const api = window.trully;
const { tr, setLanguage, localizeMarkup, locale } = window.trullyI18n;
const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const icon = (name, cls = '') => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'ic ' + cls); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + name); s.appendChild(u); return s; };

const state = {
  devices: [], settings: {}, library: { series: [], movies: [], continue: null, roots: [] },
  np: null, status: { state: 'IDLE' }, volume: null, changingAudio: false, dolbyProgress: null,
  view: 'home', seriesKey: null, season: null, filter: 'all', search: '', seeking: false,
};

// ---------- formatare ----------
const fmt = (t) => {
  t = Math.max(0, Math.floor(t || 0));
  const hh = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (hh ? hh + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};
const dur = (sec) => {
  if (!sec) return '';
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};
const clock = (secFromNow) => new Date(Date.now() + secFromNow * 1000).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const epLine = (e) => (e.kind === 'episode' ? tr("Sezonul {}, episodul {}", e.season, e.episode) : (e.year ? String(e.year) : tr("Film")));
const titleOf = (e) => (e.meta && e.meta.title) || (e.kind === 'episode' ? e.series : e.title);
const cleanErr = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---------- mesaje ----------
function toast(msg, kind = 'info', ms = 6000) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast' + (kind === 'err' ? ' err' : '');
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- cadre din filme și lumina lor ----------
const frames = new Map();
const frameKey = (file, t, width) => JSON.stringify([file, t == null ? null : Math.round(t), width]);
function frameUrl(file, t, width) {
  const key = frameKey(file, t, width);
  if (!frames.has(key)) {
    frames.set(key, api.invoke('frame', { file, t, width }).catch(() => null).then((url) => {
      frames.set(key, url);
      return url;
    }));
  }
  return Promise.resolve(frames.get(key));
}
function loadFrame(img, file, t, width = 480) {
  img.classList.remove('ready');
  img.dataset.want = `${file}|${t}`;
  const cached = frames.get(frameKey(file, t, width));
  if (typeof cached === 'string' && !img.isConnected) {
    img.src = cached;
    img.classList.add('ready');
    return;
  }
  frameUrl(file, t, width).then((url) => {
    if (!url || img.dataset.want !== `${file}|${t}`) return;
    img.onload = () => img.classList.add('ready');
    img.src = url;
  });
}
// Imaginea de la TMDB, dacă o avem; altfel un cadru din film.
const tmdbUrls = new Map();
function tmdbUrl(id) {
  if (!tmdbUrls.has(id)) tmdbUrls.set(id, api.invoke('tmdb:image', id).catch(() => null));
  return tmdbUrls.get(id);
}
function loadArt(img, entry, file, t, width) {
  const id = entry && entry.meta && entry.meta.image;
  if (!id) return loadFrame(img, file, t, width);
  if (img.dataset.want === 'tmdb|' + id) return;
  img.classList.remove('ready');
  img.dataset.want = 'tmdb|' + id;
  tmdbUrl(id).then((url) => {
    if (img.dataset.want !== 'tmdb|' + id) return;
    if (!url) { loadFrame(img, file, t, width); return; }
    img.onload = () => img.classList.add('ready');
    img.src = url;
  });
}
// Culoarea medie a cadrului devine lumina din jur (semnătura: filmul luminează camera).
function glowFrom(img) {
  try {
    const c = document.createElement('canvas');
    c.width = 24; c.height = 14;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 24, 14);
    const d = g.getImageData(0, 0, 24, 14).data;
    let r = 0, gg = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
      if (l < 18) continue; // ignorăm benzile negre
      r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++;
    }
    if (!n) return;
    r /= n; gg /= n; b /= n;
    // saturăm puțin și ridicăm luminozitatea ca lumina să se vadă pe negru
    const max = Math.max(r, gg, b) || 1, k = 235 / max;
    document.documentElement.style.setProperty('--glow', `${Math.round(r * k)} ${Math.round(gg * k)} ${Math.round(b * k)}`);
  } catch (_) {}
}

// ---------- televizor ----------
const currentDevice = () => state.devices.find((d) => d.id === state.settings.lastDevice) || state.devices[0] || null;
function renderDevices() {
  const d = currentDevice();
  if (state.remotePaired) renderRemote();
  $('deviceName').textContent = d ? d.name : tr("Caut televizoare…");
  $('deviceBtn').querySelector('svg:not(.sm) use').setAttribute('href', d && d.local ? '#i-pc' : '#i-tv');
  const live = !!state.np && ['PLAYING', 'BUFFERING'].includes(state.status.state);
  $('deviceDot').className = 'dot' + (live ? ' live' : d ? ' ready' : '');
  const list = $('deviceList');
  list.innerHTML = '';
  if (!state.devices.length) {
    list.appendChild(h('li', 'none', tr("Nu am găsit încă niciun televizor. Verifică să fie pornit și în aceeași rețea Wi-Fi, sau adaugă-l după IP.")));
  }
  for (const dev of state.devices) {
    const li = h('li');
    const b = h('button');
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(d && d.id === dev.id));
    b.appendChild(icon(dev.local ? 'pc' : /speaker|mini|nest|audio/i.test(dev.model) ? 'speaker' : 'tv'));
    const t = h('span');
    // un film rulează pe alt dispozitiv: clicul îl mută aici, din același punct
    const moveHere = !!(state.np && state.np.deviceId && state.np.deviceId !== dev.id);
    const model = dev.local ? tr("Redă în fereastra Trully") : dev.group ? tr("Grup de boxe") : dev.model === 'manual' ? tr("Adăugat după IP · {}", dev.address) : dev.model;
    t.append(h('span', 'd-name', dev.name), h('span', 'd-model' + (moveHere ? ' d-move' : ''), moveHere ? tr("Mută filmul aici") : model));
    b.append(t, icon('check', 'check'));
    b.querySelector('.check').style.visibility = d && d.id === dev.id ? 'visible' : 'hidden';
    b.onclick = async () => {
      state.settings = await api.invoke('settings:set', { lastDevice: dev.id });
      renderDevices(); renderHome(); closePops();
      if (moveHere) {
        toast(tr("Mut filmul pe {}…", dev.name), 'info', 3000);
        api.invoke('play:move', dev.id).catch((e) => toast(cleanErr(e), 'err'));
      }
    };
    li.appendChild(b);
    list.appendChild(li);
  }
  // pasul de la prima pornire
  const step = $('stepTv');
  step.classList.toggle('ok', !!d);
  $('stepTvText').textContent = d ? tr("Am găsit {}{}. Îl poți schimba din colțul de sus.", d.name, state.devices.length > 1 ? tr(" și încă {}", state.devices.length - 1) : '') : tr("Caut în rețea un televizor cu Google Cast…");
}

// ---------- navigare ----------
function go(view, opts = {}) {
  // ținem minte de unde am intrat într-un serial, ca „Înapoi” să ducă acolo
  if (view === 'series' && state.view !== 'series') state.prevView = state.view;
  state.view = view;
  if (opts.seriesKey) { state.seriesKey = opts.seriesKey; state.season = null; }
  for (const v of ['home', 'library', 'series', 'player']) $('view-' + v).hidden = v !== view;
  document.body.classList.toggle('in-player', view === 'player');
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === (view === 'series' ? '' : view))));
  render();
  $('views').scrollTop = 0;
}
function render() {
  if (state.view === 'home') renderHome();
  else if (state.view === 'library') renderLibrary();
  else if (state.view === 'player') return;
  else renderSeries();
}

// ---------- pornire ----------
async function playFile(file, fromStart = false) {
  const d = currentDevice();
  if (!d) { toast(tr("Alege mai întâi televizorul, din colțul de sus."), 'err'); openDevicePop(); return; }
  try { await api.invoke('play:file', { file, deviceId: d.id, fromStart }); } catch (e) { toast(cleanErr(e), 'err'); }
}

// ---------- Acasă ----------
function renderHome() {
  const lib = state.library;
  const empty = !lib.series.length && !lib.movies.length;
  $('homeEmpty').hidden = !empty;
  $('homeFull').hidden = empty;
  if (empty) return;
  renderHero();
  // Acasă arată doar ce ai început și n-ai terminat; restul e în Bibliotecă.
  const playingFile = state.np && state.np.file;
  const series = lib.series.filter((s) => s.watchedCount < s.episodes.length
    && (s.lastActivity || s.episodes.some((e) => e.file === playingFile)));
  const movies = lib.movies.filter((m) => (m.position && !m.watched) || m.file === playingFile);
  const sh = $('homeSeries');
  sh.innerHTML = '';
  series.forEach((s) => sh.appendChild(seriesTile(s)));
  $('seriesHead').hidden = !series.length;
  const mv = $('homeMovies');
  mv.innerHTML = '';
  movies.forEach((m) => mv.appendChild(movieTile(m)));
  $('moviesHead').hidden = !movies.length;
  $('moviesAll').hidden = !!series.length; // un singur „Toată biblioteca”, la primul raft
  $('homeNothing').hidden = !!(series.length || movies.length || !$('hero').hidden);
}

function renderHero() {
  const hero = $('hero');
  const np = state.np;
  const st = state.status;
  const d = currentDevice();
  let e, mode;
  // filmul abia ales, cât se pregătește (înainte să ajungă pe televizor)
  const starting = st.state === 'LOADING' && st.file && (!np || np.file !== st.file) ? entryFor(st.file) : null;
  // filmul ales din listă rămâne în față până alegi altul (cel care rulează se vede jos și pe card)
  const picked = state.heroFile && !(np && np.file === state.heroFile) ? entryFor(state.heroFile) : null;
  if (starting) { e = starting; mode = 'starting'; }
  else if (picked) { e = picked; mode = picked.position ? 'resume' : 'pick'; }
  else if (np && np.entry) { e = entryFor(np.file) || np.entry; mode = 'live'; }
  // „start” ar fi doar primul din bibliotecă, nu ceva început: nu-l punem în față
  else if (state.library.continue && state.library.continue.reason !== 'start') { e = state.library.continue; mode = e.reason; }
  else { hero.hidden = true; return; }
  hero.hidden = false;
  hero.classList.toggle('live', mode === 'live' || mode === 'starting');

  $('heroTitle').textContent = titleOf(e);
  const sub = $('heroSub');
  sub.innerHTML = '';
  if (e.code) sub.appendChild(h('span', 'code', e.code));
  sub.appendChild(h('span', null, e.kind === 'episode' ? (e.epTitle || tr("Episodul {}", e.episode)) : epLine(e)));
  const overview = e.overview || (e.meta && e.meta.overview) || '';
  $('heroOverview').textContent = overview;
  $('heroOverview').hidden = !overview;

  const total = (mode === 'live' ? np.duration : e.duration) || 0;
  let pos = mode === 'live' ? (st.position || 0) : (e.position || 0);
  if (mode === 'next' || mode === 'start') pos = 0;
  const left = Math.max(0, total - pos);
  const meta = $('heroMeta');
  meta.innerHTML = '';
  const add = (html) => { const s = h('span'); s.innerHTML = html; meta.appendChild(s); };
  const sep = () => meta.appendChild(document.createTextNode('  ·  '));
  if (mode === 'starting') {
    add(tr("Pornește pe <b>{}</b>", esc((d && d.name) || tr("televizor"))));
    if (st.message) { sep(); add(esc(st.message)); }
  } else if (mode === 'live') {
    const label = { PLAYING: tr("În redare"), PAUSED: tr("Pe pauză"), BUFFERING: tr("Se încarcă"), LOADING: tr("Pornește") }[st.state] || tr("Pe televizor");
    add(tr("{} pe <b>{}</b>", label, esc(np.device || (d && d.name) || 'televizor'))); sep();
    add(tr("<b>{}</b> din {}", fmt(pos), fmt(total)));
    if (st.state === 'PLAYING' && total) { sep(); add(tr("se termină la <b>{}</b>", clock(left))); }
  } else if (mode === 'resume') {
    add(tr("Rămas la <b>{}</b> din {}", fmt(pos), dur(total) || fmt(total)));
    if (total) { sep(); add(tr("dacă pornești acum, se termină la <b>{}</b>", clock(left))); }
  } else {
    if (total) { add(dur(total)); sep(); add(tr("dacă pornești acum, se termină la <b>{}</b>", clock(total))); }
    else if (mode !== 'pick') add(mode === 'next' ? tr("Episodul următor") : tr("Primul din bibliotecă"));
  }
  if (picked && np && np.entry && mode !== 'starting') {
    if (meta.childNodes.length) sep();
    add(tr("pe televizor rulează <b>{}</b>", esc(titleOf(np.entry))));
  }

  const prim = $('heroPrimary');
  const pl = prim.querySelector('span');
  const useEl = prim.querySelector('use');
  prim.disabled = mode === 'starting';
  if (mode === 'starting') {
    pl.textContent = tr("Pornește pe televizor…");
    useEl.setAttribute('href', '#i-play');
    prim.onclick = null;
  } else if (mode === 'live') {
    const playing = ['PLAYING', 'BUFFERING'].includes(st.state);
    pl.textContent = playing ? tr("Pauză") : tr("Continuă");
    useEl.setAttribute('href', playing ? '#i-pause' : '#i-play');
    prim.onclick = () => api.invoke('control', { action: playing ? 'pause' : 'play' });
  } else {
    const tv = d ? tr(" pe {}", d.name) : '';
    pl.textContent = (mode === 'resume' ? tr("Continuă") : tr("Pornește")) + tv;
    useEl.setAttribute('href', '#i-play');
    prim.onclick = () => playFile(e.file);
  }
  $('heroRestart').hidden = mode !== 'resume';
  $('heroRestart').onclick = () => playFile(e.file, true);
  const key = e.seriesKey || (e.kind === 'episode' && seriesKeyOf(e));
  $('heroEpisodes').hidden = !key;
  $('heroEpisodes').onclick = () => go('series', { seriesKey: key });
  $('heroProgress').style.width = total ? `${Math.min(100, (pos / total) * 100)}%` : '0%';

  // ce sunet și ce subtitrare va avea, spus pe înțeles
  const chips = $('heroChips');
  if (chips.dataset.file !== e.file + '|' + (state.settings.audioSystem || '')) {
    chips.dataset.file = e.file + '|' + (state.settings.audioSystem || '');
    chips.innerHTML = '';
    api.invoke('media:summary', e.file).then((list) => {
      if (!list || chips.dataset.file !== e.file + '|' + (state.settings.audioSystem || '')) return;
      chips.innerHTML = '';
      list.forEach((it) => { const c = h('span', 'chip'); c.append(icon(it.icon), document.createTextNode(it.text)); chips.appendChild(c); });
    });
  }

  const img = $('heroImg');
  const t = mode === 'resume' ? e.position : null;
  const want = e.meta && e.meta.image ? 'tmdb|' + e.meta.image : `${e.file}|${t}`;
  if (img.dataset.want !== want) {
    loadArt(img, e, e.file, t, 1280);
    img.addEventListener('load', () => glowFrom(img), { once: true });
  }
}
const entryFor = (file) => (state.library.movies || []).find((m) => m.file === file)
  || (state.library.series || []).flatMap((s) => s.episodes).find((ep) => ep.file === file) || null;
const seriesKeyOf = (e) => {
  const s = state.library.series.find((x) => x.episodes.some((ep) => ep.file === e.file));
  return s ? s.key : null;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function tileBase(file, t, menuItems, entry) {
  const b = h('div', 'tile');
  b.tabIndex = 0;
  b.setAttribute('role', 'button');
  const f = h('div', 'frame');
  const img = h('img');
  img.alt = '';
  f.appendChild(img);
  loadArt(img, entry, file, t);
  b.appendChild(f);
  if (menuItems) {
    const m = h('div', 'tile-menu');
    const mb = h('button', 'icon-btn');
    mb.setAttribute('aria-label', tr("Mai multe"));
    mb.appendChild(icon('more'));
    mb.onclick = (ev) => { ev.stopPropagation(); openMenu(mb, menuItems()); };
    m.appendChild(mb);
    f.appendChild(m);
  }
  b.addEventListener('keydown', (ev) => {
    if (ev.target === b && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      b.click();
    }
  });
  return { b, f };
}

function seriesTile(s) {
  const target = s.next || s.episodes[s.episodes.length - 1];
  const { b, f } = tileBase(target.file, target.position, () => [
    [tr("Toate episoadele"), () => go('series', { seriesKey: s.key })],
    [tr("Marchează tot ca văzut"), () => api.invoke('library:watched', { files: s.episodes.map((e) => e.file), watched: true })],
    [tr("Arată în folder"), () => api.invoke('library:reveal', target.file)],
    [tr("Scoate din bibliotecă"), () => api.invoke('library:hide', s.episodes.map((e) => e.file))],
  ], s);
  const done = s.watchedCount === s.episodes.length;
  const live = state.np && s.episodes.find((ep) => ep.file === state.np.file);
  b.classList.toggle('playing', !!live);
  const badge = live ? h('span', 'badge live', tr("Rulează pe TV · {}", live.code))
    : h('span', 'badge' + (done ? ' done' : ''), done ? tr("Văzut tot") : s.next ? s.next.code : '');
  if (badge.textContent) f.appendChild(badge);
  const p = h('div', 'progress');
  const pi = h('i');
  pi.style.width = `${(s.watchedCount / s.episodes.length) * 100}%`;
  p.appendChild(pi);
  f.appendChild(p);
  b.append(h('div', 't-title', (s.meta && s.meta.title) || s.title));
  const sub = h('div', 't-sub');
  sub.innerHTML = done ? tr("{} episoade", s.episodes.length) : s.next && s.next.position
    ? tr("Continuă <b>{}</b> · rămas {}", s.next.code, dur((s.next.duration || 0) - s.next.position) || '')
    : tr("Urmează <b>{}</b>{}", s.next ? s.next.code : '', s.next && s.next.epTitle ? ' · ' + esc(s.next.epTitle) : '');
  b.append(sub);
  b.onclick = () => go('series', { seriesKey: s.key });
  return b;
}

function movieTile(m) {
  const { b, f } = tileBase(m.file, null, () => [
    [m.position ? tr("Continuă redarea") : tr("Redă filmul"), () => playFile(m.file)],
    ...(m.position ? [[tr("Redă de la început"), () => playFile(m.file, true)]] : []),
    [m.watched ? tr("Marchează ca nevăzut") : tr("Marchează ca văzut"), () => api.invoke('library:watched', { files: [m.file], watched: !m.watched })],
    [tr("Arată în folder"), () => api.invoke('library:reveal', m.file)],
    [tr("Scoate din bibliotecă"), () => api.invoke('library:hide', [m.file])],
  ], m);
  const playing = !!(state.np && state.np.file === m.file);
  if (playing) f.appendChild(h('span', 'badge live', tr("Rulează pe TV")));
  else if (m.watched) f.appendChild(h('span', 'badge done', tr("Văzut")));
  b.classList.toggle('playing', playing);
  if (m.position && m.duration) {
    const p = h('div', 'progress'); const pi = h('i'); pi.style.width = `${(m.position / m.duration) * 100}%`; p.appendChild(pi); f.appendChild(p);
  }
  b.append(h('div', 't-title', (m.meta && m.meta.title) || m.title));
  b.append(h('div', 't-sub', [m.year, m.position ? tr("rămas la {}", fmt(m.position)) : dur(m.duration)].filter(Boolean).join(' · ')));
  b.dataset.movie = m.file;
  b.setAttribute('aria-label', m.title);
  // Clic: filmul vine în față (sus), de unde îl pornești. Dublu-clic: pornește direct.
  b.setAttribute('aria-pressed', String(heroShows(m.file)));
  b.onclick = () => pickMovie(m.file);
  b.ondblclick = () => { if (!playing) playFile(m.file); };
  return b;
}

// Ce film arată partea de sus: cel ales din listă, altfel cel care rulează.
const heroShows = (file) => (state.heroFile || (state.np && state.np.file)) === file;

function pickMovie(file) {
  state.heroFile = state.np && state.np.file === file ? null : file;
  // în Bibliotecă filmul doar se selectează (îl pornești din meniul „⋯” sau cu dublu-clic)
  if (state.view !== 'home') {
    document.querySelectorAll('[data-movie]').forEach((t) => t.setAttribute('aria-pressed', String(heroShows(t.dataset.movie))));
    return;
  }
  renderHome();
  $('views').scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// ---------- meniu contextual ----------
function openMenu(anchor, items) {
  closePops();
  const pop = h('div', 'popover menu-pop');
  pop.style.minWidth = '210px';
  pop.style.padding = '6px';
  items.forEach(([label, fn]) => {
    const it = h('button', 'menu-item', label);
    it.style.cssText = 'display:block;width:100%;text-align:left;background:none;border:0;padding:9px 12px;border-radius:9px;font-weight:600;font-size:13px';
    it.onmouseenter = () => { it.style.background = 'var(--surface-2)'; };
    it.onmouseleave = () => { it.style.background = 'none'; };
    it.onclick = async () => {
      closePops();
      try { await fn(); }
      catch (e) { toast(cleanErr(e), 'err'); }
    };
    pop.appendChild(it);
  });
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  const below = r.bottom + 6;
  const above = (r.top ?? r.bottom) - pop.offsetHeight - 6;
  const top = below + pop.offsetHeight <= window.innerHeight - 8 ? below : above;
  pop.style.top = `${Math.max(8, Math.min(top, window.innerHeight - pop.offsetHeight - 8))}px`;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left))}px`;
  pop.dataset.menu = '1';
  pop.querySelector('button')?.focus({ preventScroll: true });
}

// ---------- bibliotecă ----------
function renderLibrary() {
  const lib = state.library;
  const q = state.search.toLowerCase();
  const grid = $('libGrid');
  grid.innerHTML = '';
  let n = 0;
  if (state.filter !== 'movies') for (const s of lib.series) if (!q || s.title.toLowerCase().includes(q)) { grid.appendChild(seriesTile(s)); n++; }
  if (state.filter !== 'series') for (const m of lib.movies) if (!q || m.title.toLowerCase().includes(q)) { grid.appendChild(movieTile(m)); n++; }
  $('libNone').hidden = n > 0 || (!lib.series.length && !lib.movies.length);
  $('libNone').textContent = q ? tr("Nimic nu se potrivește căutării.") : '';
  const roots = $('rootList');
  roots.innerHTML = '';
  for (const r of lib.roots) {
    const li = h('li');
    li.appendChild(icon('folder'));
    li.appendChild(h('span', null, r));
    const x = h('button', 'icon-btn sm');
    x.title = tr("Nu mai urmări acest folder");
    x.setAttribute('aria-label', tr("Nu mai urmări acest folder"));
    x.appendChild(icon('close'));
    x.onclick = () => api.invoke('library:removeRoot', r);
    li.appendChild(x);
    roots.appendChild(li);
  }
  if (!lib.roots.length) roots.appendChild(h('li', null, tr("Niciun folder încă.")));
}

// ---------- serial ----------
function renderSeries() {
  const s = state.library.series.find((x) => x.key === state.seriesKey);
  if (!s) { go('library'); return; }
  $('seriesTitle').textContent = s.title;
  // lumina camerei vine din episodul care urmează din serialul deschis
  const lightFrom = s.next || s.episodes[0];
  if (renderSeries.lit !== lightFrom.file) {
    renderSeries.lit = lightFrom.file;
    frameUrl(lightFrom.file, lightFrom.position, 480).then((url) => {
      if (!url) return;
      const im = new Image();
      im.onload = () => glowFrom(im);
      im.src = url;
    });
  }
  const seasons = s.seasons;
  if (state.season == null || !seasons.includes(state.season)) state.season = (s.next && s.next.season) || seasons[0];
  $('seriesSub').textContent = tr("{} episoade{} · {} văzute", s.episodes.length, seasons.length > 1 ? tr(" în {} sezoane", seasons.length) : '', s.watchedCount);
  const tabs = $('seasonTabs');
  tabs.innerHTML = '';
  tabs.hidden = seasons.length < 2;
  for (const n of seasons) {
    const t = h('button', 'seg-btn', tr("Sezonul {}", n));
    t.setAttribute('aria-selected', String(n === state.season));
    t.onclick = () => { state.season = n; renderSeries(); };
    tabs.appendChild(t);
  }
  const eps = s.episodes.filter((e) => e.season === state.season);
  const rows = $('epRows');
  rows.innerHTML = '';
  const playingFile = state.np && state.np.file;
  for (const e of eps) {
    const r = h('div', 'ep-row');
    r.setAttribute('role', 'row');
    if (e.watched) r.classList.add('watched');
    if (s.next && s.next.file === e.file) r.classList.add('next');
    if (playingFile === e.file) r.classList.add('playing');
    const th = h('div', 'ep-thumb');
    const img = h('img'); img.alt = '';
    th.appendChild(img);
    loadFrame(img, e.file, e.position, 320);
    const stc = h('div', 'ep-state');
    if (playingFile === e.file) stc.textContent = tr("Pe televizor acum");
    else if (e.watched) { stc.append(icon('check', 'sm'), document.createTextNode(tr("Văzut"))); }
    else if (e.position) { const bar = h('span', 'bar'); const bi = h('i'); bi.style.width = `${e.duration ? (e.position / e.duration) * 100 : 0}%`; bar.appendChild(bi); stc.append(document.createTextNode(tr("Rămas la {}", fmt(e.position))), bar); }
    else if (s.next && s.next.file === e.file) stc.textContent = tr("Urmează");
    const pb = h('button', 'ep-play');
    pb.setAttribute('aria-label', tr("Pornește {}", e.code));
    pb.appendChild(icon('play'));
    pb.onclick = (ev) => { ev.stopPropagation(); playFile(e.file); };
    r.append(th, h('span', 'ep-code', e.code), h('span', 'ep-name', e.epTitle || tr("Episodul {}", e.episode)), h('span', 'num', e.duration ? dur(e.duration) : '–'), stc, pb);
    r.ondblclick = () => playFile(e.file);
    r.oncontextmenu = (ev) => {
      ev.preventDefault();
      openMenu({ getBoundingClientRect: () => ({ bottom: ev.clientY, left: ev.clientX }) }, [
        [tr("Pornește"), () => playFile(e.file)],
        ...(e.position ? [[tr("De la început"), () => playFile(e.file, true)]] : []),
        [e.watched ? tr("Marchează ca nevăzut") : tr("Marchează ca văzut"), () => api.invoke('library:watched', { files: [e.file], watched: !e.watched })],
        [tr("Caută subtitrare online"), () => openSubSearch(e.file)],
        [tr("Arată în folder"), () => api.invoke('library:reveal', e.file)],
      ]);
    };
    rows.appendChild(r);
  }
  // cât durează restul sezonului de la episodul următor
  const fromIdx = Math.max(0, eps.findIndex((e) => s.next && e.file === s.next.file));
  const rest = s.next && s.next.season === state.season ? eps.slice(fromIdx).filter((e) => !e.watched) : [];
  const total = rest.reduce((a, e) => a + Math.max(0, (e.duration || 0) - (e.position || 0)), 0);
  $('seriesEnd').innerHTML = rest.length && total
    ? tr("Dacă pornești acum {}, sezonul se termină la <b>{}</b> ({}).", rest.length > 1 ? tr("și lași să ruleze cele {} episoade rămase", rest.length) : tr("ultimul episod rămas"), clock(total), dur(total))
    : '';
  const sp = $('seriesPlay');
  sp.hidden = !s.next;
  sp.querySelector('span').textContent = s.next ? (s.next.position ? tr("Continuă {}", s.next.code) : tr("Pornește {}", s.next.code)) : '';
  sp.onclick = () => s.next && playFile(s.next.file);
  const allWatched = eps.every((e) => e.watched);
  $('seriesMark').querySelector('span').textContent = allWatched ? tr("Marchează sezonul nevăzut") : tr("Marchează sezonul văzut");
  $('seriesMark').onclick = () => api.invoke('library:watched', { files: eps.map((e) => e.file), watched: !allWatched });
}

// ---------- bara de redare ----------
function renderPlayer() {
  const np = state.np;
  const st = state.status;
  const loading = st.state === 'LOADING';
  const show = !!np || loading;
  $('player').hidden = !show;
  $('quickStereoBtn').hidden = !loading || !st.canStartStereo;
  // „Sari peste intro”, cât timp suntem în intro (până cu 3 s înainte de final)
  const intro = np && np.intro;
  const inIntro = !!(intro && !loading && st.position != null && st.position >= Math.max(0, intro.start - 1) && st.position < intro.end - 3);
  $('skipIntroBtn').hidden = !inIntro;
  $('pvSkipIntro').hidden = !inIntro;
  document.body.classList.toggle('has-player', show);
  if (!show) return;
  // cât se pregătește alt film, bara arată deja filmul nou
  const startingFile = loading && st.file && (!np || np.file !== st.file) ? st.file : null;
  const e = startingFile ? entryFor(startingFile) : np && np.entry;
  $('npTitle').textContent = e ? (e.kind === 'episode' ? `${e.series} · ${e.code}` : e.title) : (st.title || '');
  const stEl = $('npState');
  const busy = loading || st.state === 'BUFFERING';
  stEl.className = busy ? 'busy' : '';
  const MODE = { direct: tr("fișierul merge direct"), copy: tr("video copiat"), hls: tr("conversie din mers"), surround: np && np.audioLabel };
  if (loading) stEl.textContent = st.message || (state.changingAudio ? tr("Schimb pista audio…") : tr("Pornește pe televizor…"));
  else if (np) {
    const where = np.device ? tr("pe {}", np.device) : '';
    const what = { PLAYING: tr("În redare"), PAUSED: tr("Pe pauză"), BUFFERING: tr("Se încarcă"), IDLE: tr("Oprit") }[st.state] || '';
    const tor = state.torrent && state.torrent.name === np.name && !state.torrent.done
      ? tr("torrent {}% · ↓ {} MB/s · {} surse", Math.floor(state.torrent.progress * 100), mb(state.torrent.down), state.torrent.peers) : null;
    stEl.textContent = [`${what} ${where}`.trim(), tor || state.dolbyProgress || MODE[np.mode]].filter(Boolean).join(' · ');
  }
  const img = $('npImg');
  const imgFile = startingFile || (np && np.file);
  if (imgFile && img.dataset.want !== `${imgFile}|null`) loadFrame(img, imgFile, null, 320);
  const playing = ['PLAYING', 'BUFFERING'].includes(st.state);
  $('playIcon').setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('prevBtn').disabled = !np || np.index <= 0;
  $('nextBtn').disabled = !np || !np.next;
  $('nextBtn').title = np && np.next ? tr("Următorul: {}", np.next.code || np.next.title) : tr("Episodul următor");
  const total = (np && np.duration) || st.duration || 0;
  if (total) { seek.max = Math.floor(total); $('tDur').textContent = fmt(total); }
  if (!state.seeking && st.position != null) { seek.value = Math.floor(st.position); $('tPos').textContent = fmt(st.position); }
  paintRange(seek);
}
function paintRange(r) { r.style.setProperty('--pct', `${((+r.value - +r.min) / ((+r.max - +r.min) || 1)) * 100}%`); }

// ---------- sunet și subtitrare ----------
function renderAv() {
  const np = state.np;
  const a = $('audioSel');
  a.innerHTML = '';
  (np ? np.audio : []).forEach((t) => {
    const o = h('option');
    o.value = t.index;
    o.textContent = [t.language && t.language.toUpperCase(), t.title, t.codec && t.codec.toUpperCase(), t.channels > 2 ? `${t.channels === 6 ? '5.1' : t.channels === 8 ? '7.1' : t.channels + tr(" canale")}` : 'stereo'].filter(Boolean).join(' · ');
    a.appendChild(o);
  });
  if (np) a.value = np.audioIndex;
  a.disabled = state.changingAudio || !np || np.audio.length < 2;
  const MODE = {
    direct: tr("Fișierul merge pe televizor așa cum e."),
    copy: tr("Imaginea merge neschimbată; Trully convertește doar sunetul."),
    hls: tr("Trully convertește fișierul din mers pentru televizor."),
    surround: tr("Sunetul {} merge spre soundbar.", np && np.audioLabel),
  };
  $('avMode').textContent = np ? MODE[np.mode] || '' : '';
  // întârzierea sunetului: se aplică doar când Trully convertește fluxul
  const delay = np ? np.audioDelay || 0 : 0;
  const shiftable = !!np && ['hls', 'copy'].includes(np.mode);
  $('adVal').textContent = `${delay > 0 ? '+' : ''}${delay} ms`;
  $('adMinus').disabled = $('adPlus').disabled = !np;
  $('adHint').textContent = !np ? '' : shiftable
    ? tr("Se ține minte pentru {}. Plus: sunetul vine mai târziu; minus: mai devreme.", np.device || '')
    : tr("Filmul merge direct pe dispozitiv, deci Trully nu poate muta sunetul. Folosește sincronizarea A/V din setările televizorului, sau reglajul se aplică de la următorul film convertit.");
  const s = $('subSel');
  s.innerHTML = '';
  (np ? np.subtitles : []).forEach((t) => { const o = h('option'); o.value = t.id; o.textContent = t.label; s.appendChild(o); });
  if (np) s.value = np.subtitle;
  $('subOffset').textContent = `${(np ? np.subOffset : 0).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
}

// ---------- popovere ----------
function closePops() {
  $('devicePop').hidden = true;
  $('avPop').hidden = true;
  $('deviceBtn').setAttribute('aria-expanded', 'false');
  document.querySelectorAll('[data-menu]').forEach((m) => m.remove());
}
function openDevicePop() { closePops(); renderDevices(); $('devicePop').hidden = false; $('deviceBtn').setAttribute('aria-expanded', 'true'); api.invoke('devices:refresh'); }
$('deviceBtn').onclick = (e) => { e.stopPropagation(); $('devicePop').hidden ? openDevicePop() : closePops(); };
$('avBtn').onclick = (e) => { e.stopPropagation(); const open = $('avPop').hidden; closePops(); if (open) { renderAv(); $('avPop').hidden = false; } };
document.addEventListener('mousedown', (e) => {
  if (e.target.closest('.popover') || e.target.closest('#deviceBtn') || e.target.closest('#avBtn')) return;
  closePops();
});
$('deviceRefresh').onclick = async () => { state.devices = await api.invoke('devices:refresh'); renderDevices(); toast(tr("Caut televizoare în rețea…"), 'info', 2500); };
$('ipForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const id = await api.invoke('devices:add', $('ipInput').value.trim());
    state.settings = await api.invoke('settings:set', { lastDevice: id });
    $('ipInput').value = '';
    renderDevices();
  } catch (err) { toast(cleanErr(err), 'err'); }
};

// ---------- controale ----------
const seek = $('seek');
$('playBtn').onclick = () => api.invoke('control', { action: ['PLAYING', 'BUFFERING'].includes(state.status.state) ? 'pause' : 'play' });
$('stopBtn').onclick = () => api.invoke('control', { action: 'stop' });
$('quickStereoBtn').onclick = async () => {
  const button = $('quickStereoBtn');
  button.disabled = true;
  try {
    await api.invoke('control', { action: 'quickStereo' });
  } catch (error) {
    toast(cleanErr(error), 'err');
  } finally {
    button.disabled = false;
  }
};
$('backBtn').onclick = () => api.invoke('control', { action: 'skip', value: -10 });
$('fwdBtn').onclick = () => api.invoke('control', { action: 'skip', value: 30 });
$('nextBtn').onclick = () => api.invoke('control', { action: 'next' });
$('prevBtn').onclick = () => api.invoke('control', { action: 'prev' });
seek.oninput = () => { state.seeking = true; $('tPos').textContent = fmt(+seek.value); paintRange(seek); };
seek.onchange = async () => { await api.invoke('control', { action: 'seek', value: +seek.value }); setTimeout(() => { state.seeking = false; }, 1500); };
let volTimer;
let volumeRequest = 0;
let volumePending = false;
const vol = $('vol');
function renderVolume(volume) {
  if (!volume) return;
  state.volume = volume;
  if (!volumePending && Number.isFinite(volume.level)) {
    vol.value = Math.round(volume.level * 100);
    paintRange(vol);
  }
  $('muteIcon').setAttribute('href', volume.muted ? '#i-mute' : '#i-vol');
}
vol.oninput = () => {
  paintRange(vol);
  const value = vol.value / 100;
  const request = ++volumeRequest;
  volumePending = true;
  clearTimeout(volTimer);
  volTimer = setTimeout(async () => {
    let volume;
    try {
      volume = await api.invoke('control', { action: 'volume', value });
    } catch (e) {
      if (request === volumeRequest) toast(tr("Nu am putut schimba volumul: ") + e.message, 'err');
    } finally {
      if (request === volumeRequest) {
        volumePending = false;
        renderVolume(volume || state.volume);
      }
    }
  }, 120);
};
$('muteBtn').onclick = async () => {
  try {
    const r = await api.invoke('control', { action: 'mute', value: !state.volume?.muted });
    if (!r?.remote) renderVolume(r);
  } catch (e) {
    toast(tr("Nu am putut schimba starea sunetului: ") + cleanErr(e), 'err');
  }
};

// Televizor asociat ca telecomandă: volumul soundbarului se schimbă în pași, ca de pe telecomandă.
const remotePaired = () => { const d = currentDevice(); return !!(d && (state.remotePaired || []).includes(d.id)); };
function renderRemote() {
  const paired = remotePaired();
  // cu soundbar, volumul Cast nu ajunge la el: în loc de bară arătăm direct asocierea
  const soundbar = ['dd', 'ddp'].includes(state.settings.audioSystem);
  const dev = currentDevice();
  const needPair = !paired && soundbar && !!dev && !dev.local; // pe calculator sunetul iese din PC
  $('volPairBtn').hidden = !needPair;
  vol.hidden = paired || needPair;
  $('volDownBtn').hidden = !paired;
  $('volUpBtn').hidden = !paired;
  $('muteBtn').title = $('muteBtn').ariaLabel = paired ? tr("Fără sunet / cu sunet") : tr("Fără sunet");
  const d = currentDevice();
  $('sRemoteHint').textContent = paired
    ? tr("{} e asociat: butoanele de volum din Trully schimbă volumul soundbarului.", d.name)
    : tr("Cu soundbar sau receiver pe HDMI, volumul se schimbă doar de pe telecomanda televizorului. Asociază televizorul ca Trully să poată trimite tastele de volum.");
  $('sRemotePair').hidden = paired || !d;
  $('sRemoteForget').hidden = !paired;
}
let volSteps = 0;
let volStepTimer;
function stepVolume(dir) {
  volSteps += dir;
  clearTimeout(volStepTimer);
  // apăsările rapide se trimit împreună
  volStepTimer = setTimeout(async () => {
    const value = volSteps;
    volSteps = 0;
    if (!value) return;
    try { await api.invoke('control', { action: 'volumeStep', value }); }
    catch (e) { toast(cleanErr(e), 'err'); }
  }, 150);
}
$('volDownBtn').onclick = () => stepVolume(-1);
$('volUpBtn').onclick = () => stepVolume(1);
let remoteHintShown = false;
vol.addEventListener('change', () => {
  if (remoteHintShown || !['dd', 'ddp'].includes(state.settings.audioSystem)) return;
  remoteHintShown = true;
  toast(tr("Nu se schimbă volumul soundbarului? Asociază televizorul din Setări → Sunet."), 'info', 9000);
});

// Asocierea pornește la fel din bara de jos sau din Setări → Sunet.
$('sRemotePair').onclick = () => beginPairing($('sRemotePair'));
$('volPairBtn').onclick = () => beginPairing($('volPairBtn'));
async function beginPairing(button) {
  const d = currentDevice();
  if (!d) return;
  button.disabled = true;
  try {
    await api.invoke('remote:pairStart', d.id);
    $('pairCode').value = '';
    $('pairErr').textContent = '';
    $('pairFor').textContent = tr("Pe {} a apărut un cod de 6 caractere. Scrie-l aici.", d.name);
    $('pairDialog').showModal();
    $('pairCode').focus();
  } catch (e) {
    toast(cleanErr(e), 'err');
  } finally {
    button.disabled = false;
  }
}
$('pairForm').onsubmit = async (event) => {
  if (event.submitter?.value === 'close') { api.invoke('remote:pairCancel'); return; }
  event.preventDefault();
  const ok = $('pairOk');
  ok.disabled = true;
  try {
    await api.invoke('remote:pairFinish', $('pairCode').value);
    $('pairDialog').close();
    toast(tr("Gata: volumul din Trully schimbă acum volumul soundbarului."), 'info', 5000);
  } catch (e) {
    $('pairErr').textContent = cleanErr(e);
  } finally {
    ok.disabled = false;
  }
};
$('pairDialog').addEventListener('cancel', () => api.invoke('remote:pairCancel'));
$('sRemoteForget').onclick = () => { const d = currentDevice(); if (d) api.invoke('remote:forget', d.id); };
api.on('remote', (r) => { state.remotePaired = r.paired; renderRemote(); });
$('audioSel').onchange = async (event) => {
  const select = event.currentTarget;
  state.changingAudio = true;
  select.disabled = true;
  try {
    await api.invoke('track:audio', +select.value);
  } catch (error) {
    toast(cleanErr(error), 'err');
  } finally {
    state.changingAudio = false;
    renderAv();
  }
};
$('subSel').onchange = async () => {
  try {
    await api.invoke('track:subtitle', $('subSel').value);
  } catch (e) {
    if (state.np) $('subSel').value = state.np.subtitle;
    toast(tr("Nu am putut activa subtitrarea: ") + e.message, 'err');
  }
};
$('subFile').onclick = () => api.invoke('subtitle:pick');
$('subOnline').onclick = () => state.np && openSubSearch(state.np.file);
$('adMinus').onclick = () => state.np && api.invoke('audio:delay', (state.np.audioDelay || 0) - 50);
$('adPlus').onclick = () => state.np && api.invoke('audio:delay', (state.np.audioDelay || 0) + 50);
$('subMinus').onclick =() => state.np && api.invoke('subtitle:offset', state.np.subOffset - 0.5);
$('subPlus').onclick = () => state.np && api.invoke('subtitle:offset', state.np.subOffset + 0.5);

// previzualizare la derulare
const thumbs = { pending: false, want: null, last: null };
async function pumpThumb() {
  if (thumbs.pending || thumbs.want == null) return;
  const t = thumbs.want; thumbs.want = null; thumbs.pending = true;
  try { const url = await api.invoke('thumb', t); if (url && !$('preview').hidden) $('previewImg').src = url; } catch (_) {}
  thumbs.pending = false; pumpThumb();
}
function showPreview(clientX) {
  if (!state.np || !(+seek.max)) return;
  const r = seek.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (clientX - r.left - 7) / (r.width - 14)));
  const t = frac * +seek.max;
  const p = $('preview');
  p.hidden = false;
  p.style.left = `${Math.min(r.width - 112, Math.max(112, 7 + frac * (r.width - 14)))}px`;
  $('previewTime').textContent = fmt(t);
  const key = Math.round(t / 2) * 2;
  if (key !== thumbs.last) { thumbs.last = key; thumbs.want = key; pumpThumb(); }
}
seek.addEventListener('mousemove', (e) => showPreview(e.clientX));
seek.addEventListener('mouseleave', () => { if (!state.seeking) $('preview').hidden = true; });
seek.addEventListener('change', () => setTimeout(() => { $('preview').hidden = true; }, 400));

// ---------- navigare și bibliotecă ----------
document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => go(t.dataset.view); });
document.querySelectorAll('[data-goto]').forEach((b) => { b.onclick = () => go(b.dataset.goto); });
document.querySelectorAll('[data-pick]').forEach((b) => { b.onclick = () => api.invoke('library:pick', { folder: b.dataset.pick === 'folder' }); });
$('seriesBack').onclick = () => go(state.prevView || 'home');
$('rescanBtn').onclick = async () => { await api.invoke('library:rescan'); toast(tr("Biblioteca e la zi."), 'info', 2500); };
$('libSearch').oninput = () => { state.search = $('libSearch').value; renderLibrary(); };
document.querySelectorAll('[data-filter]').forEach((b) => {
  b.onclick = () => { state.filter = b.dataset.filter; document.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); renderLibrary(); };
});

// drag & drop oriunde
let dragDepth = 0;
document.addEventListener('dragenter', (e) => { e.preventDefault(); if (++dragDepth === 1) $('dropOverlay').hidden = false; });
document.addEventListener('dragleave', (e) => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $('dropOverlay').hidden = true; } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0; $('dropOverlay').hidden = true;
  let paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
  const torrentFile = paths.find((p) => /\.torrent$/i.test(p));
  if (torrentFile) openTorrentDialog(torrentFile);
  paths = paths.filter((p) => !/\.torrent$/i.test(p));
  if (!paths.length) return;
  const n = await api.invoke('library:add', paths);
  toast(n ? tr("Am adăugat în bibliotecă.") : tr("Era deja în bibliotecă."), 'info', 3000);
});

// ---------- torrent ----------
const mb = (n) => (n / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 });
const size = (n) => (n >= 1e9 ? tr("{} GB", (n / 1e9).toLocaleString(undefined, { maximumFractionDigits: 1 })) : tr("{} MB", Math.round(n / 1e6)));
let tOpened = null; // { infoHash, name, files }

function openTorrentDialog(source) {
  closePops();
  $('tErr').textContent = '';
  if (source) $('tSource').value = source;
  if (!$('tDialog').open) $('tDialog').showModal();
  api.invoke('torrent:list').then(renderTorrentList).catch(() => {});
  if (source) openTorrentSource();
  else $('tSource').focus();
}

async function openTorrentSource() {
  const source = $('tSource').value.trim();
  if (!source) { $('tErr').textContent = tr("Lipește un link magnet sau alege un fișier .torrent."); return; }
  const button = $('tOpen');
  button.disabled = true;
  button.textContent = tr("Caut surse…");
  $('tErr').textContent = '';
  $('tFound').hidden = true;
  try {
    tOpened = await api.invoke('torrent:open', source);
    $('tName').textContent = tOpened.name;
    const sel = $('tFileSel');
    sel.innerHTML = '';
    for (const f of tOpened.files) {
      const o = document.createElement('option');
      o.value = f.index;
      o.textContent = `${f.name} · ${size(f.length)}`;
      sel.appendChild(o);
    }
    $('tFileField').hidden = tOpened.files.length < 2;
    const d = currentDevice();
    $('tPlayLabel').textContent = d ? tr("Pornește pe {}", d.name) : tr("Pornește pe televizor");
    $('tFound').hidden = false;
    $('tPlay').focus();
  } catch (e) {
    $('tErr').textContent = cleanErr(e);
  } finally {
    button.disabled = false;
    button.textContent = tr("Deschide");
  }
}

$('torrentBtn').onclick = () => openTorrentDialog();
$('tFile').onclick = async () => {
  const p = await api.invoke('torrent:pick');
  if (p) { $('tSource').value = p; openTorrentSource(); }
};
$('tForm').onsubmit = async (event) => {
  const action = event.submitter?.value;
  if (action === 'close') return;
  event.preventDefault();
  if (action === 'play') {
    const d = currentDevice();
    if (!d) { $('tErr').textContent = tr("Alege mai întâi televizorul, din colțul de sus."); return; }
    if (!tOpened) return;
    $('tDialog').close();
    api.invoke('torrent:play', { infoHash: tOpened.infoHash, index: +$('tFileSel').value, deviceId: d.id })
      .catch((e) => toast(cleanErr(e), 'err'));
    return;
  }
  openTorrentSource();
};

function renderTorrentList(list) {
  state.torrents = list || [];
  const ul = $('tList');
  ul.innerHTML = '';
  const active = state.torrents.filter((t) => t.selected >= 0);
  $('tListWrap').hidden = !active.length;
  for (const t of active) {
    const li = h('li');
    li.append(h('span', 't-title', t.name));
    const pct = Math.floor(t.progress * 100);
    li.append(h('span', 't-meta', tr("{}% · ↓ {} MB/s · {} surse", pct, mb(t.down), t.peers)));
    const actions = h('div', 'row-actions tight');
    const stop = h('button', 'btn small', tr("Oprește"));
    stop.type = 'button';
    stop.title = tr("Oprește descărcarea; ce s-a descărcat rămâne pe disc");
    stop.onclick = () => api.invoke('torrent:remove', { infoHash: t.infoHash, deleteFiles: false });
    const del = h('button', 'btn small', tr("Șterge"));
    del.type = 'button';
    del.onclick = () => {
      if (confirm(tr("Ștergi „{}” de pe disc? Nu se poate anula.", t.name))) api.invoke('torrent:remove', { infoHash: t.infoHash, deleteFiles: true });
    };
    actions.append(stop, del);
    li.append(actions);
    const bar = h('div', 't-bar'); const bi = h('i'); bi.style.width = pct + '%'; bar.appendChild(bi);
    li.append(bar);
    ul.appendChild(li);
  }
}
api.on('torrents', renderTorrentList);
api.on('torrent', (st) => { state.torrent = st; renderPlayer(); if (st && $('tDialog').open) api.invoke('torrent:list').then(renderTorrentList).catch(() => {}); });

// magnet lipit oriunde (în afara câmpurilor de text)
document.addEventListener('paste', (e) => {
  if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
  const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
  if (/^\s*magnet:\?/i.test(text)) { e.preventDefault(); openTorrentDialog(text.trim()); }
});

// ---------- telecomanda pe telefon ----------
async function openPhoneDialog() {
  closePops();
  const info = await api.invoke('phone:info');
  $('phoneQr').src = info.qr;
  $('phoneUrl').textContent = info.url;
  if (!$('phoneDialog').open) $('phoneDialog').showModal();
}
$('phoneBtn').onclick = () => openPhoneDialog().catch((e) => toast(cleanErr(e), 'err'));
// cât e deschisă fereastra, Trully așteaptă primul semn de la telefon și o închide singur
const phoneDialogWatch = new MutationObserver(() => api.invoke('phone:waiting', $('phoneDialog').open));
phoneDialogWatch.observe($('phoneDialog'), { attributes: true, attributeFilter: ['open'] });
api.on('phone:connected', () => {
  if (!$('phoneDialog').open) return;
  $('phoneDialog').close();
  toast(tr("Telefonul s-a conectat. Îl poți pune pe ecranul de start ca aplicație."), 'info', 5000);
});
$('phoneReset').onclick = async () => {
  await api.invoke('phone:reset');
  await openPhoneDialog();
  toast(tr("Linkul vechi nu mai merge. Scanează codul nou."), 'info', 4000);
};

// ---------- player pe acest calculator ----------
// Main trimite comenzi ca unui Chromecast (local:load / local:cmd); aici le executăm pe un <video>
// și raportăm starea înapoi (local:report), cu același format.
const pv = $('pv');
let pvSeq = 0;
let pvHls = null;
let pvLastReport = 0;

function pvState() {
  if (pv.error) return 'IDLE';
  if (pv.ended) return 'IDLE';
  if (pv.paused) return 'PAUSED';
  return pv.readyState < 3 ? 'BUFFERING' : 'PLAYING';
}
function pvReport(extra = {}) {
  pvLastReport = Date.now();
  api.invoke('local:report', {
    seq: pvSeq, playerState: pvState(), currentTime: pv.currentTime || 0,
    duration: Number.isFinite(pv.duration) ? pv.duration : undefined,
    volume: { level: pv.volume, muted: pv.muted }, ...extra,
  }).catch(() => {});
}
function pvReset() {
  if (pvHls) { pvHls.destroy(); pvHls = null; }
  pv.pause();
  pv.removeAttribute('src');
  pv.querySelectorAll('track').forEach((t) => t.remove());
  pv.load();
}
function pvTracks(ids) {
  [...pv.textTracks].forEach((t, i) => {
    const el = pv.querySelectorAll('track')[i];
    t.mode = el && ids.includes(+el.dataset.id) ? 'showing' : 'disabled';
  });
}
function pvStyle(style) {
  if (!style) return;
  pv.style.setProperty('--cue-scale', style.fontScale || 1);
  pv.classList.toggle('cue-bg', /^#000000(?!00)/i.test(style.backgroundColor || '') && !/00$/i.test(style.backgroundColor || ''));
}
async function toggleFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  else await $('pvStage').requestFullscreen().catch(() => {});
}

api.on('local:load', ({ seq, media, opts }) => {
  pvSeq = seq;
  pvReset();
  $('pvTitle').textContent = (media.metadata && media.metadata.title) || '';
  $('pvWaitText').textContent = tr("Se încarcă…");
  $('pvWait').hidden = false;
  if (state.view !== 'player') go('player');
  for (const t of media.tracks || []) {
    const el = document.createElement('track');
    el.kind = 'subtitles';
    el.label = t.name;
    el.srclang = t.language || 'und';
    el.src = t.trackContentId;
    el.dataset.id = t.trackId;
    pv.appendChild(el);
  }
  pvStyle(media.textTrackStyle);
  const start = opts.currentTime || 0;
  let done = false;
  const fail = (msg) => { if (done || seq !== pvSeq) return; done = true; $('pvWait').hidden = true; pvReport({ error: msg }); };
  const ok = () => {
    if (done || seq !== pvSeq) return;
    done = true;
    pvTracks(opts.activeTrackIds || []);
    if (opts.autoplay !== false) pv.play().catch(() => {});
    pvReport({ loaded: true });
  };
  pv.addEventListener('loadedmetadata', () => {
    if (seq !== pvSeq) return;
    if (start && !pvHls) pv.currentTime = start;
    ok();
  }, { once: true });
  if (/mpegurl/i.test(media.contentType)) {
    if (!window.Hls || !Hls.isSupported()) { fail(tr("Playerul nu poate reda conversia din mers.")); return; }
    pvHls = new Hls({ enableWorker: false, startPosition: start, maxBufferLength: 30 });
    pvHls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      if (!done) fail(tr("Playerul nu a putut porni filmul ({}).", data.details));
      else pvReport({ playerState: 'IDLE', idleReason: 'ERROR' });
    });
    pvHls.loadSource(media.contentId);
    pvHls.attachMedia(pv);
  } else {
    pv.src = media.contentId;
  }
  pv.addEventListener('error', () => fail(tr("Calculatorul nu poate reda direct acest fișier.")), { once: true });
});

api.on('local:cmd', ({ seq, cmd, value }) => {
  if (seq !== pvSeq && cmd !== 'stop') return;
  if (cmd === 'play') pv.play().catch(() => {});
  else if (cmd === 'pause') pv.pause();
  else if (cmd === 'seek') pv.currentTime = value;
  else if (cmd === 'tracks') { pvTracks(value.ids || []); pvStyle(value.style); }
  else if (cmd === 'volume') { pv.volume = value.level; pv.muted = !!value.muted; }
  else if (cmd === 'stop') {
    pvReset();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (state.view === 'player') go('home');
  }
});

for (const ev of ['play', 'pause', 'playing', 'waiting', 'seeked', 'volumechange']) pv.addEventListener(ev, () => pvReport());
pv.addEventListener('timeupdate', () => { if (Date.now() - pvLastReport > 900) pvReport(); });
pv.addEventListener('ended', () => pvReport({ playerState: 'IDLE', idleReason: 'FINISHED' }));
pv.addEventListener('playing', () => { $('pvWait').hidden = true; });
pv.addEventListener('waiting', () => { $('pvWaitText').textContent = tr("Se încarcă…"); $('pvWait').hidden = false; });
pv.addEventListener('dblclick', toggleFullscreen);
pv.addEventListener('click', () => $('playBtn').click());
$('pvFull').onclick = toggleFullscreen;
$('skipIntroBtn').onclick = () => api.invoke('intro:skip');

// temporizator de oprire
function renderSleep() {
  const sl = state.np && state.np.sleep;
  const btn = $('sleepBtn');
  btn.classList.toggle('on', !!sl);
  let label = '';
  if (sl && sl.mode === 'episode') label = tr("ep.");
  else if (sl && sl.endsAt) label = tr("{} min", Math.max(1, Math.ceil((sl.endsAt - Date.now()) / 60000)));
  $('sleepLeft').textContent = label;
  btn.title = sl ? (sl.mode === 'episode' ? tr("Se oprește la finalul episodului") : tr("Se oprește peste {}", label)) : tr("Temporizator de oprire");
}
setInterval(() => { if (state.np && state.np.sleep) renderSleep(); }, 15000);
$('sleepBtn').onclick = () => {
  const sl = state.np && state.np.sleep;
  const set = (mode) => api.invoke('sleep:set', mode).catch((e) => toast(cleanErr(e), 'err'));
  const isEpisode = state.np && state.np.entry && state.np.entry.kind === 'episode';
  openMenu($('sleepBtn'), [
    [tr("Oprește peste 15 min"), () => set(15)],
    [tr("Oprește peste 30 min"), () => set(30)],
    [tr("Oprește peste 60 min"), () => set(60)],
    [tr("Oprește peste 90 min"), () => set(90)],
    [isEpisode ? tr("La finalul episodului") : tr("La finalul filmului"), () => set('episode')],
    ...(sl ? [[tr("Anulează temporizatorul"), () => set(null)]] : []),
  ]);
};
$('pvSkipIntro').onclick = (e) => { e.stopPropagation(); api.invoke('intro:skip'); };
$('pvBack').onclick = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); go('home'); };
// din bara de jos, înapoi la film când rulează pe calculator
$('npTitle').addEventListener('click', () => { if (state.np && state.np.device === tr("Acest calculator")) go('player'); });
$('npImg').addEventListener('click', () => { if (state.np && state.np.device === tr("Acest calculator")) go('player'); });

// taste
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePops(); if (!$('settings').hidden) closeSettings(); return; }
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range') return;
  if (document.querySelector('dialog[open]') || !state.np) return;
  if (e.code === 'Space') { e.preventDefault(); $('playBtn').click(); }
  else if (e.code === 'KeyF' && state.view === 'player') { e.preventDefault(); toggleFullscreen(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? -60 : -10 }); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? 60 : 30 }); }
});

// ---------- setări ----------
const AUDIO_HINTS = {
  stereo: "Sunetul filmelor convertite e stereo. Filmele redate direct își păstrează sunetul original.",
  dd: "Dolby Digital merge neschimbat spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital 5.1 înainte de redare.",
  ddp: "Dolby Digital și Dolby Digital Plus (inclusiv Atmos din DD+) merg neschimbate spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital Plus 5.1 înainte de redare. Chromecast nu transmite DTS.",
};
function openSettings() { closePops(); renderSettings(); $('settings').hidden = false; }
function closeSettings() { $('settings').hidden = true; }
$('settingsBtn').onclick = () => ($('settings').hidden ? openSettings() : closeSettings());
$('settingsClose').onclick = closeSettings;
async function saveSetting(patch, restyle) {
  state.settings = await api.invoke('settings:set', patch);
  renderSettings();
  renderRemote();
  if (restyle) api.invoke('subtitle:style');
}
function renderSettings() {
  const s = state.settings;
  $('sLanguage').value = s.language || 'ro';
  $('sAudio').value = s.audioSystem || 'stereo';
  $('sAudioHint').textContent = tr(AUDIO_HINTS[$('sAudio').value] || '');
  $('sMaxHeight').value = String(s.maxHeight);
  $('sTvCaps').value = s.tvCaps || 'auto';
  api.invoke('tv:caps').then((c) => {
    if (!c) { $('sTvCapsHint').textContent = ''; return; }
    $('sTvCapsHint').textContent = c.hevc
      ? tr("{}: filmele HEVC și HDR merg pe televizor așa cum sunt, în 4K.", c.name)
      : tr("{}: filmele HEVC se convertesc în H.264, iar HDR în SDR (culori corecte, fără HDR).", c.name);
  });
  $('sCopy').checked = s.copyVideo !== false;
  $('sForce').checked = !!s.forceTranscode;
  $('sSubSize').value = s.subSize; paintRange($('sSubSize'));
  $('sSubSizeVal').textContent = Math.round(s.subSize * 100) + '%';
  $('sSubBg').checked = !!s.subBackground;
  $('osKey').value = s.osApiKey || '';
  $('osLangs').value = s.subLanguages || 'ro,en';
  $('sTorEnc').value = s.torrentEncryption || 'prefer';
  $('sAutoSubs').checked = s.autoSubs !== false;
  if (document.activeElement !== $('tmdbKey')) $('tmdbKey').value = s.tmdbKey || '';
  renderTmdbState();
  $('sTorStealth').checked = s.torrentStealth !== false;
  $('sTorVpn').checked = !!s.torrentVpnOnly;
  api.invoke('vpn:status').then((name) => {
    $('sTorVpnState').textContent = name ? tr("VPN pornit acum: {}.", name) : tr("Nu văd niciun VPN pornit acum.");
  }).catch(() => {});
  renderOs();
}
$('sAutoSubs').onchange = () => saveSetting({ autoSubs: $('sAutoSubs').checked });
let tmdbChecked = null;
async function renderTmdbState(force) {
  if (!state.settings.tmdbKey) { $('tmdbState').textContent = ''; return; }
  if (force || !tmdbChecked) tmdbChecked = await api.invoke('tmdb:check').catch((e) => ({ ok: false, error: cleanErr(e) }));
  $('tmdbState').textContent = tmdbChecked.ok
    ? tr("Cheia merge. Imaginile și descrierile se completează în fundal.")
    : tr("Cheia nu merge: {}", tmdbChecked.error || '');
}
$('tmdbKey').onchange = async () => {
  state.settings = await api.invoke('settings:set', { tmdbKey: $('tmdbKey').value.trim() });
  renderTmdbState(true);
};
$('sTorEnc').onchange =() => saveSetting({ torrentEncryption: $('sTorEnc').value });
$('sTorStealth').onchange = () => saveSetting({ torrentStealth: $('sTorStealth').checked });
$('sTorVpn').onchange = () => saveSetting({ torrentVpnOnly: $('sTorVpn').checked });
$('sLanguage').onchange = async (event) => {
  const select = event.currentTarget;
  select.disabled = true;
  try {
    await api.invoke('settings:language', select.value);
    sessionStorage.setItem('reopenSettings', 'true');
    location.reload();
  } catch (error) {
    select.value = state.settings.language || 'ro';
    select.disabled = false;
    toast(cleanErr(error), 'err');
  }
};
$('sAudio').onchange = () => saveSetting({ audioSystem: $('sAudio').value });
$('sMaxHeight').onchange = () => saveSetting({ maxHeight: +$('sMaxHeight').value });
$('sTvCaps').onchange = () => saveSetting({ tvCaps: $('sTvCaps').value });
$('sCopy').onchange = () => saveSetting({ copyVideo: $('sCopy').checked });
$('sForce').onchange = () => saveSetting({ forceTranscode: $('sForce').checked });
$('sSubSize').oninput = () => { paintRange($('sSubSize')); $('sSubSizeVal').textContent = Math.round($('sSubSize').value * 100) + '%'; };
$('sSubSize').onchange = () => saveSetting({ subSize: +$('sSubSize').value }, true);
$('sSubBg').onchange = () => saveSetting({ subBackground: $('sSubBg').checked }, true);
$('osKey').onchange = () => saveSetting({ osApiKey: $('osKey').value.trim() });
$('osLangs').onchange = () => saveSetting({ subLanguages: $('osLangs').value.trim() || 'ro,en' });
async function renderOs() {
  const st = await api.invoke('os:status');
  $('osLoggedOut').hidden = !!st.user;
  $('osLoggedIn').hidden = !st.user;
  $('osWho').textContent = st.user ? tr("Conectat ca {}", st.user) + (st.remaining != null ? tr(" · {} descărcări rămase", st.remaining) : '') : '';
}
$('osLogin').onclick = async () => {
  $('osLogin').disabled = true;
  try { await api.invoke('os:login', { username: $('osUser').value.trim(), password: $('osPass').value }); $('osPass').value = ''; renderOs(); }
  catch (e) { toast(cleanErr(e), 'err'); }
  $('osLogin').disabled = false;
};
$('osLogout').onclick = async () => { await api.invoke('os:logout'); renderOs(); };

// ---------- OpenSubtitles ----------
const osState = { file: null };
function renderQuota(st) {
  if (!st) return;
  $('osQuota').textContent = st.user
    ? tr("Conectat ca {}", st.user) + (st.remaining != null ? tr(" · {} descărcări rămase azi", st.remaining) : '')
    : tr("Fără cont, OpenSubtitles permite doar câteva descărcări pe zi.");
}
async function openSubSearch(file) {
  closePops();
  osState.file = file;
  const st = await api.invoke('os:status');
  $('osFor').textContent = file.split(/[\\/]/).pop();
  $('osQuery').value = '';
  $('osQuery').placeholder = tr("Titlu (gol = după numele fișierului)");
  $('osQLangs').value = st.languages || 'ro,en';
  $('osResults').innerHTML = '';
  renderQuota(st);
  $('osDialog').showModal();
  if (!st.hasKey) { $('osMsg').textContent = tr("Adaugă mai întâi cheia API în Setări, la OpenSubtitles."); return; }
  runSubSearch();
}
async function runSubSearch() {
  const msg = $('osMsg'), list = $('osResults');
  msg.textContent = tr("Caut…");
  list.innerHTML = '';
  try {
    const q = $('osQuery').value.trim();
    const r = await api.invoke('os:search', { file: osState.file, query: q || null, languages: $('osQLangs').value });
    if (!q && r.query) $('osQuery').placeholder = r.query;
    renderQuota(r.status);
    const exact = r.items.filter((i) => i.hashMatch).length;
    msg.textContent = r.items.length
      ? tr("{} rezultate", r.items.length) + (exact ? tr(", dintre care {} făcute exact pentru fișierul tău (deja sincronizate)", exact) : '') + '.'
      : tr("Nimic găsit. Încearcă alt titlu sau alte limbi.");
    for (const it of r.items) {
      const li = h('li');
      const rel = h('span', 'rel', it.release);
      rel.title = it.release + (it.title ? '\n' + it.title : '');
      [[it.hashMatch, 'match', tr("potrivire exactă")], [it.hearingImpaired, '', tr("pentru surzi")], [it.machine, 'warn', tr("traducere automată")], [it.parts > 1, 'warn', tr("{} părți", it.parts)]]
        .forEach(([on, cls, text]) => { if (on) rel.appendChild(h('span', 'tag ' + cls, text)); });
      const btn = h('button', 'btn small primary', tr("Descarcă"));
      btn.type = 'button';
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = tr("Descarc…");
        try {
          const d = await api.invoke('os:download', { file: osState.file, fileId: it.fileId, language: it.language });
          renderQuota(d.status);
          toast(tr("Subtitrare salvată lângă film: ") + d.path.split(/[\\/]/).pop(), 'info', 4000);
          $('osDialog').close();
        } catch (e) { btn.disabled = false; btn.textContent = tr("Descarcă"); msg.textContent = cleanErr(e); }
      };
      li.append(h('span', 'lang', it.language), rel, h('span', 'meta', it.downloads.toLocaleString(locale()) + tr(" descărcări")), btn);
      list.appendChild(li);
    }
  } catch (e) { msg.textContent = cleanErr(e); }
}
$('osForm').addEventListener('submit', (e) => { if (e.submitter && e.submitter.value === 'search') { e.preventDefault(); runSubSearch(); } });

// ---------- evenimente din aplicație ----------
api.on('devices', (d) => { state.devices = d; renderDevices(); if (state.view === 'home') renderHero(); });
api.on('library', (l) => { state.library = l; render(); });
api.on('nowPlaying', (np) => { state.np = np; renderPlayer(); renderSleep(); renderDevices(); if (!$('avPop').hidden) renderAv(); render(); });
api.on('status', (st) => {
  const prev = state.status.state;
  state.status = { ...state.status, message: undefined, canStartStereo: false, ...st };
  if (st.state === 'ERROR' || st.state === 'DISCONNECTED') { if (st.message) toast(st.message, 'err'); }
  if (st.state === 'IDLE' && !state.np) state.status = { state: 'IDLE' };
  renderPlayer();
  if (prev !== state.status.state) renderDevices();
  if (state.view === 'home' && (state.np || st.state === 'LOADING' || prev === 'LOADING')) renderHero();
});
api.on('volume', renderVolume);
api.on('dolbyProgress', (message) => { state.dolbyProgress = message; renderPlayer(); });
function renderEncoder(e) {
  $('sEncoder').textContent = ({ h264_nvenc: tr("NVIDIA NVENC (placa video)"), h264_qsv: tr("Intel Quick Sync (placa video)"), h264_amf: tr("AMD AMF (placa video)"), libx264: tr("x264 (procesor)") })[e] || e;
}
api.on('encoder', renderEncoder);
api.on('log', (line) => { const el = $('log'); el.textContent = (el.textContent + new Date().toLocaleTimeString(locale()) + '  ' + line + '\n').slice(-20000); });
api.on('toast', (msg) => toast(msg, 'info', 7000));
api.on('ocr', (o) => {
  if (o.error) return toast(tr("Recunoașterea subtitrării a eșuat: ") + o.error, 'err');
  if (o.done) return toast(tr("Subtitrarea e gata. O pornesc pe televizor…"), 'info', 4000);
  toast(tr("Citesc subtitrarea din imagini… {}%", o.pct), 'info', 120000);
});
api.on('queue', () => {});

// ---------- pornire ----------
(async () => {
  const init = await api.invoke('init');
  setLanguage(init.settings.language);
  localizeMarkup(document);
  Object.assign(state, { devices: init.devices, settings: init.settings, np: init.nowPlaying,
    library: init.library, dolbyProgress: init.dolbyProgress, remotePaired: init.remotePaired || [] });
  renderRemote();
  if (init.status) state.status = init.status;
  $('version').textContent = `Trully ${init.version}`;
  if (init.encoder) renderEncoder(init.encoder);
  renderDevices(); renderPlayer(); render();
  paintRange(vol);
  if (sessionStorage.getItem('reopenSettings')) {
    sessionStorage.removeItem('reopenSettings');
    openSettings();
    $('sLanguage').focus();
  }
})();
