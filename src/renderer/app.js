const api = window.trully;
const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const icon = (name, cls = '') => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'ic ' + cls); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + name); s.appendChild(u); return s; };

const state = {
  devices: [], settings: {}, library: { series: [], movies: [], continue: null, roots: [] },
  np: null, status: { state: 'IDLE' }, volume: null,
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
const clock = (secFromNow) => new Date(Date.now() + secFromNow * 1000).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' });
const epLine = (e) => (e.kind === 'episode' ? `Sezonul ${e.season}, episodul ${e.episode}` : (e.year ? String(e.year) : 'Film'));
const titleOf = (e) => (e.kind === 'episode' ? e.series : e.title);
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
function frameUrl(file, t, width) {
  const key = `${file}|${t == null ? '' : Math.round(t)}|${width}`;
  if (!frames.has(key)) frames.set(key, api.invoke('frame', { file, t, width }).catch(() => null));
  return frames.get(key);
}
function loadFrame(img, file, t, width = 480) {
  img.classList.remove('ready');
  img.dataset.want = `${file}|${t}`;
  frameUrl(file, t, width).then((url) => {
    if (!url || img.dataset.want !== `${file}|${t}`) return;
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
  $('deviceName').textContent = d ? d.name : 'Caut televizoare…';
  const live = !!state.np && ['PLAYING', 'BUFFERING'].includes(state.status.state);
  $('deviceDot').className = 'dot' + (live ? ' live' : d ? ' ready' : '');
  const list = $('deviceList');
  list.innerHTML = '';
  if (!state.devices.length) {
    list.appendChild(h('li', 'none', 'Nu am găsit încă niciun televizor. Verifică să fie pornit și în aceeași rețea Wi-Fi, sau adaugă-l după IP.'));
  }
  for (const dev of state.devices) {
    const li = h('li');
    const b = h('button');
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(d && d.id === dev.id));
    b.appendChild(icon(/speaker|mini|nest|audio/i.test(dev.model) ? 'speaker' : 'tv'));
    const t = h('span');
    t.append(h('span', 'd-name', dev.name), h('span', 'd-model', dev.group ? 'Grup de boxe' : dev.model === 'manual' ? `Adăugat după IP · ${dev.address}` : dev.model));
    b.append(t, icon('check', 'check'));
    b.querySelector('.check').style.visibility = d && d.id === dev.id ? 'visible' : 'hidden';
    b.onclick = async () => { state.settings = await api.invoke('settings:set', { lastDevice: dev.id }); renderDevices(); renderHome(); closePops(); };
    li.appendChild(b);
    list.appendChild(li);
  }
  // pasul de la prima pornire
  const step = $('stepTv');
  step.classList.toggle('ok', !!d);
  $('stepTvText').textContent = d ? `Am găsit ${d.name}${state.devices.length > 1 ? ` și încă ${state.devices.length - 1}` : ''}. Îl poți schimba din colțul de sus.` : 'Caut în rețea un televizor cu Google Cast…';
}

// ---------- navigare ----------
function go(view, opts = {}) {
  // ținem minte de unde am intrat într-un serial, ca „Înapoi” să ducă acolo
  if (view === 'series' && state.view !== 'series') state.prevView = state.view;
  state.view = view;
  if (opts.seriesKey) { state.seriesKey = opts.seriesKey; state.season = null; }
  for (const v of ['home', 'library', 'series']) $('view-' + v).hidden = v !== view;
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === (view === 'series' ? '' : view))));
  render();
  $('views').scrollTop = 0;
}
function render() {
  if (state.view === 'home') renderHome();
  else if (state.view === 'library') renderLibrary();
  else renderSeries();
}

// ---------- pornire ----------
async function playFile(file, fromStart = false) {
  const d = currentDevice();
  if (!d) { toast('Alege mai întâi televizorul, din colțul de sus.', 'err'); openDevicePop(); return; }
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
  const sh = $('homeSeries');
  sh.innerHTML = '';
  lib.series.slice(0, 8).forEach((s) => sh.appendChild(seriesTile(s)));
  $('seriesHead').hidden = !lib.series.length;
  const mv = $('homeMovies');
  mv.innerHTML = '';
  lib.movies.slice(0, 8).forEach((m) => mv.appendChild(movieTile(m)));
  $('moviesHead').hidden = !lib.movies.length;
}

function renderHero() {
  const hero = $('hero');
  const np = state.np;
  const st = state.status;
  const d = currentDevice();
  let e, mode;
  if (np && np.entry) { e = np.entry; mode = 'live'; }
  else if (state.library.continue) { e = state.library.continue; mode = e.reason; }
  else { hero.hidden = true; return; }
  hero.hidden = false;
  hero.classList.toggle('live', mode === 'live');

  $('heroTitle').textContent = titleOf(e);
  const sub = $('heroSub');
  sub.innerHTML = '';
  if (e.code) sub.appendChild(h('span', 'code', e.code));
  sub.appendChild(h('span', null, e.kind === 'episode' ? (e.epTitle || `Episodul ${e.episode}`) : epLine(e)));

  const total = (mode === 'live' ? np.duration : e.duration) || 0;
  let pos = mode === 'live' ? (st.position || 0) : (e.position || 0);
  if (mode === 'next' || mode === 'start') pos = 0;
  const left = Math.max(0, total - pos);
  const meta = $('heroMeta');
  meta.innerHTML = '';
  const add = (html) => { const s = h('span'); s.innerHTML = html; meta.appendChild(s); };
  const sep = () => meta.appendChild(document.createTextNode('  ·  '));
  if (mode === 'live') {
    const label = { PLAYING: 'În redare', PAUSED: 'Pe pauză', BUFFERING: 'Se încarcă', LOADING: 'Pornește' }[st.state] || 'Pe televizor';
    add(`${label} pe <b>${esc(np.device || (d && d.name) || 'televizor')}</b>`); sep();
    add(`<b>${fmt(pos)}</b> din ${fmt(total)}`);
    if (st.state === 'PLAYING' && total) { sep(); add(`se termină la <b>${clock(left)}</b>`); }
  } else if (mode === 'resume') {
    add(`Rămas la <b>${fmt(pos)}</b> din ${dur(total) || fmt(total)}`);
    if (total) { sep(); add(`dacă pornești acum, se termină la <b>${clock(left)}</b>`); }
  } else {
    if (total) { add(dur(total)); sep(); add(`dacă pornești acum, se termină la <b>${clock(total)}</b>`); }
    else add(mode === 'next' ? 'Episodul următor' : 'Primul din bibliotecă');
  }

  const prim = $('heroPrimary');
  const pl = prim.querySelector('span');
  const useEl = prim.querySelector('use');
  if (mode === 'live') {
    const playing = ['PLAYING', 'BUFFERING'].includes(st.state);
    pl.textContent = playing ? 'Pauză' : 'Continuă';
    useEl.setAttribute('href', playing ? '#i-pause' : '#i-play');
    prim.onclick = () => api.invoke('control', { action: playing ? 'pause' : 'play' });
  } else {
    const tv = d ? ` pe ${d.name}` : '';
    pl.textContent = (mode === 'resume' ? 'Continuă' : 'Pornește') + tv;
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
  const want = `${e.file}|${t}`;
  if (img.dataset.want !== want) {
    loadFrame(img, e.file, t, 1280);
    img.addEventListener('load', () => glowFrom(img), { once: true });
  }
}
const seriesKeyOf = (e) => {
  const s = state.library.series.find((x) => x.episodes.some((ep) => ep.file === e.file));
  return s ? s.key : null;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function tileBase(file, t, menuItems) {
  const b = h('div', 'tile');
  b.tabIndex = 0;
  b.setAttribute('role', 'button');
  const f = h('div', 'frame');
  const img = h('img');
  img.alt = '';
  f.appendChild(img);
  loadFrame(img, file, t);
  b.appendChild(f);
  if (menuItems) {
    const m = h('div', 'tile-menu');
    const mb = h('button', 'icon-btn');
    mb.setAttribute('aria-label', 'Mai multe');
    mb.appendChild(icon('more'));
    mb.onclick = (ev) => { ev.stopPropagation(); openMenu(mb, menuItems()); };
    m.appendChild(mb);
    f.appendChild(m);
  }
  b.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); b.click(); } });
  return { b, f };
}

function seriesTile(s) {
  const target = s.next || s.episodes[s.episodes.length - 1];
  const { b, f } = tileBase(target.file, target.position, () => [
    ['Toate episoadele', () => go('series', { seriesKey: s.key })],
    ['Marchează tot ca văzut', () => api.invoke('library:watched', { files: s.episodes.map((e) => e.file), watched: true })],
    ['Arată în folder', () => api.invoke('library:reveal', target.file)],
    ['Scoate din bibliotecă', () => api.invoke('library:hide', s.episodes.map((e) => e.file))],
  ]);
  const done = s.watchedCount === s.episodes.length;
  const badge = h('span', 'badge' + (done ? ' done' : ''), done ? 'Văzut tot' : s.next ? s.next.code : '');
  if (badge.textContent) f.appendChild(badge);
  const p = h('div', 'progress');
  const pi = h('i');
  pi.style.width = `${(s.watchedCount / s.episodes.length) * 100}%`;
  p.appendChild(pi);
  f.appendChild(p);
  b.append(h('div', 't-title', s.title));
  const sub = h('div', 't-sub');
  sub.innerHTML = done ? `${s.episodes.length} episoade` : s.next && s.next.position
    ? `Continuă <b>${s.next.code}</b> · rămas ${dur((s.next.duration || 0) - s.next.position) || ''}`
    : `Urmează <b>${s.next ? s.next.code : ''}</b>${s.next && s.next.epTitle ? ' · ' + esc(s.next.epTitle) : ''}`;
  b.append(sub);
  b.onclick = () => go('series', { seriesKey: s.key });
  return b;
}

function movieTile(m) {
  const { b, f } = tileBase(m.file, m.position, () => [
    [m.watched ? 'Marchează ca nevăzut' : 'Marchează ca văzut', () => api.invoke('library:watched', { files: [m.file], watched: !m.watched })],
    ['Arată în folder', () => api.invoke('library:reveal', m.file)],
    ['Scoate din bibliotecă', () => api.invoke('library:hide', [m.file])],
  ]);
  if (m.watched) f.appendChild(h('span', 'badge done', 'Văzut'));
  if (m.position && m.duration) {
    const p = h('div', 'progress'); const pi = h('i'); pi.style.width = `${(m.position / m.duration) * 100}%`; p.appendChild(pi); f.appendChild(p);
  }
  b.append(h('div', 't-title', m.title));
  b.append(h('div', 't-sub', [m.year, m.position ? `rămas la ${fmt(m.position)}` : dur(m.duration)].filter(Boolean).join(' · ')));
  b.onclick = () => playFile(m.file);
  return b;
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
    it.onclick = () => { closePops(); fn(); };
    pop.appendChild(it);
  });
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = `${r.bottom + 6}px`;
  pop.style.left = `${Math.min(window.innerWidth - 230, r.left)}px`;
  pop.dataset.menu = '1';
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
  $('libNone').textContent = q ? 'Nimic nu se potrivește căutării.' : '';
  const roots = $('rootList');
  roots.innerHTML = '';
  for (const r of lib.roots) {
    const li = h('li');
    li.appendChild(icon('folder'));
    li.appendChild(h('span', null, r));
    const x = h('button', 'icon-btn sm');
    x.title = 'Nu mai urmări acest folder';
    x.setAttribute('aria-label', 'Nu mai urmări acest folder');
    x.appendChild(icon('close'));
    x.onclick = () => api.invoke('library:removeRoot', r);
    li.appendChild(x);
    roots.appendChild(li);
  }
  if (!lib.roots.length) roots.appendChild(h('li', null, 'Niciun folder încă.'));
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
  $('seriesSub').textContent = `${s.episodes.length} episoade${seasons.length > 1 ? ` în ${seasons.length} sezoane` : ''} · ${s.watchedCount} văzute`;
  const tabs = $('seasonTabs');
  tabs.innerHTML = '';
  tabs.hidden = seasons.length < 2;
  for (const n of seasons) {
    const t = h('button', 'seg-btn', `Sezonul ${n}`);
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
    if (playingFile === e.file) stc.textContent = 'Pe televizor acum';
    else if (e.watched) { stc.append(icon('check', 'sm'), document.createTextNode('Văzut')); }
    else if (e.position) { const bar = h('span', 'bar'); const bi = h('i'); bi.style.width = `${e.duration ? (e.position / e.duration) * 100 : 0}%`; bar.appendChild(bi); stc.append(document.createTextNode(`Rămas la ${fmt(e.position)}`), bar); }
    else if (s.next && s.next.file === e.file) stc.textContent = 'Urmează';
    const pb = h('button', 'ep-play');
    pb.setAttribute('aria-label', `Pornește ${e.code}`);
    pb.appendChild(icon('play'));
    pb.onclick = (ev) => { ev.stopPropagation(); playFile(e.file); };
    r.append(th, h('span', 'ep-code', e.code), h('span', 'ep-name', e.epTitle || `Episodul ${e.episode}`), h('span', 'num', e.duration ? dur(e.duration) : '–'), stc, pb);
    r.ondblclick = () => playFile(e.file);
    r.oncontextmenu = (ev) => {
      ev.preventDefault();
      openMenu({ getBoundingClientRect: () => ({ bottom: ev.clientY, left: ev.clientX }) }, [
        ['Pornește', () => playFile(e.file)],
        ...(e.position ? [['De la început', () => playFile(e.file, true)]] : []),
        [e.watched ? 'Marchează ca nevăzut' : 'Marchează ca văzut', () => api.invoke('library:watched', { files: [e.file], watched: !e.watched })],
        ['Caută subtitrare online', () => openSubSearch(e.file)],
        ['Arată în folder', () => api.invoke('library:reveal', e.file)],
      ]);
    };
    rows.appendChild(r);
  }
  // cât durează restul sezonului de la episodul următor
  const fromIdx = Math.max(0, eps.findIndex((e) => s.next && e.file === s.next.file));
  const rest = s.next && s.next.season === state.season ? eps.slice(fromIdx).filter((e) => !e.watched) : [];
  const total = rest.reduce((a, e) => a + Math.max(0, (e.duration || 0) - (e.position || 0)), 0);
  $('seriesEnd').innerHTML = rest.length && total
    ? `Dacă pornești acum ${rest.length > 1 ? `și lași să ruleze cele ${rest.length} episoade rămase` : 'ultimul episod rămas'}, sezonul se termină la <b>${clock(total)}</b> (${dur(total)}).`
    : '';
  const sp = $('seriesPlay');
  sp.hidden = !s.next;
  sp.querySelector('span').textContent = s.next ? (s.next.position ? `Continuă ${s.next.code}` : `Pornește ${s.next.code}`) : '';
  sp.onclick = () => s.next && playFile(s.next.file);
  const allWatched = eps.every((e) => e.watched);
  $('seriesMark').querySelector('span').textContent = allWatched ? 'Marchează sezonul nevăzut' : 'Marchează sezonul văzut';
  $('seriesMark').onclick = () => api.invoke('library:watched', { files: eps.map((e) => e.file), watched: !allWatched });
}

// ---------- bara de redare ----------
function renderPlayer() {
  const np = state.np;
  const st = state.status;
  const loading = st.state === 'LOADING';
  const show = !!np || loading;
  $('player').hidden = !show;
  document.body.classList.toggle('has-player', show);
  if (!show) return;
  const e = np && np.entry;
  $('npTitle').textContent = e ? (e.kind === 'episode' ? `${e.series} · ${e.code}` : e.title) : (st.title || '');
  const stEl = $('npState');
  const busy = loading || st.state === 'BUFFERING';
  stEl.className = busy ? 'busy' : '';
  const MODE = { direct: 'fișierul merge direct', copy: 'video copiat', hls: 'conversie din mers', surround: np && np.audioLabel };
  if (loading) stEl.textContent = st.message || 'Pornește pe televizor…';
  else if (np) {
    const where = np.device ? `pe ${np.device}` : '';
    const what = { PLAYING: 'În redare', PAUSED: 'Pe pauză', BUFFERING: 'Se încarcă', IDLE: 'Oprit' }[st.state] || '';
    stEl.textContent = [`${what} ${where}`.trim(), MODE[np.mode]].filter(Boolean).join(' · ');
  }
  const img = $('npImg');
  if (np && img.dataset.want !== `${np.file}|null`) loadFrame(img, np.file, null, 320);
  const playing = ['PLAYING', 'BUFFERING'].includes(st.state);
  $('playIcon').setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('prevBtn').disabled = !np || np.index <= 0;
  $('nextBtn').disabled = !np || !np.next;
  $('nextBtn').title = np && np.next ? `Următorul: ${np.next.code || np.next.title}` : 'Episodul următor';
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
    o.textContent = [t.language && t.language.toUpperCase(), t.title, t.codec && t.codec.toUpperCase(), t.channels > 2 ? `${t.channels === 6 ? '5.1' : t.channels === 8 ? '7.1' : t.channels + ' canale'}` : 'stereo'].filter(Boolean).join(' · ');
    a.appendChild(o);
  });
  if (np) a.value = np.audioIndex;
  a.disabled = !np || np.audio.length < 2;
  const MODE = {
    direct: 'Fișierul merge pe televizor așa cum e.',
    copy: 'Imaginea merge neschimbată; Trully convertește doar sunetul.',
    hls: 'Trully convertește fișierul din mers pentru televizor.',
    surround: `Sunetul ${np && np.audioLabel} merge spre soundbar.`,
  };
  $('avMode').textContent = np ? MODE[np.mode] || '' : '';
  const s = $('subSel');
  s.innerHTML = '';
  (np ? np.subtitles : []).forEach((t) => { const o = h('option'); o.value = t.id; o.textContent = t.label; s.appendChild(o); });
  if (np) s.value = np.subtitle;
  $('subOffset').textContent = `${(np ? np.subOffset : 0).toFixed(1).replace('.', ',')} s`;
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
$('deviceRefresh').onclick = async () => { state.devices = await api.invoke('devices:refresh'); renderDevices(); toast('Caut televizoare în rețea…', 'info', 2500); };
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
$('backBtn').onclick = () => api.invoke('control', { action: 'skip', value: -10 });
$('fwdBtn').onclick = () => api.invoke('control', { action: 'skip', value: 30 });
$('nextBtn').onclick = () => api.invoke('control', { action: 'next' });
$('prevBtn').onclick = () => api.invoke('control', { action: 'prev' });
seek.oninput = () => { state.seeking = true; $('tPos').textContent = fmt(+seek.value); paintRange(seek); };
seek.onchange = async () => { await api.invoke('control', { action: 'seek', value: +seek.value }); setTimeout(() => { state.seeking = false; }, 1500); };
let volTimer;
const vol = $('vol');
vol.oninput = () => { paintRange(vol); clearTimeout(volTimer); volTimer = setTimeout(() => api.invoke('control', { action: 'volume', value: vol.value / 100 }), 120); };
$('muteBtn').onclick = () => api.invoke('control', { action: 'mute', value: !(state.volume && state.volume.muted) });
$('audioSel').onchange = () => api.invoke('track:audio', +$('audioSel').value);
$('subSel').onchange = () => api.invoke('track:subtitle', $('subSel').value);
$('subFile').onclick = () => api.invoke('subtitle:pick');
$('subOnline').onclick = () => state.np && openSubSearch(state.np.file);
$('subMinus').onclick = () => state.np && api.invoke('subtitle:offset', state.np.subOffset - 0.5);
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
$('rescanBtn').onclick = async () => { await api.invoke('library:rescan'); toast('Biblioteca e la zi.', 'info', 2500); };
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
  const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  const n = await api.invoke('library:add', paths);
  toast(n ? 'Am adăugat în bibliotecă.' : 'Era deja în bibliotecă.', 'info', 3000);
});

// taste
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePops(); if (!$('settings').hidden) closeSettings(); return; }
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range') return;
  if (document.querySelector('dialog[open]') || !state.np) return;
  if (e.code === 'Space') { e.preventDefault(); $('playBtn').click(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? -60 : -10 }); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? 60 : 30 }); }
});

// ---------- setări ----------
const AUDIO_HINTS = {
  stereo: 'Sunetul filmelor convertite e stereo. Filmele redate direct își păstrează sunetul original.',
  dd: 'Dolby Digital merge neschimbat spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital 5.1 înainte de redare.',
  ddp: 'Dolby Digital și Dolby Digital Plus (inclusiv Atmos din DD+) merg neschimbate spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital Plus 5.1 înainte de redare. Chromecast nu transmite DTS.',
};
function openSettings() { closePops(); renderSettings(); $('settings').hidden = false; }
function closeSettings() { $('settings').hidden = true; }
$('settingsBtn').onclick = () => ($('settings').hidden ? openSettings() : closeSettings());
$('settingsClose').onclick = closeSettings;
async function saveSetting(patch, restyle) {
  state.settings = await api.invoke('settings:set', patch);
  renderSettings();
  if (restyle) api.invoke('subtitle:style');
}
function renderSettings() {
  const s = state.settings;
  $('sAudio').value = s.audioSystem || 'stereo';
  $('sAudioHint').textContent = AUDIO_HINTS[$('sAudio').value];
  $('sMaxHeight').value = String(s.maxHeight);
  $('sTvCaps').value = s.tvCaps || 'auto';
  api.invoke('tv:caps').then((c) => {
    if (!c) { $('sTvCapsHint').textContent = ''; return; }
    $('sTvCapsHint').textContent = c.hevc
      ? `${c.name}: filmele HEVC și HDR merg pe televizor așa cum sunt, în 4K.`
      : `${c.name}: filmele HEVC se convertesc în H.264, iar HDR în SDR (culori corecte, fără HDR).`;
  });
  $('sCopy').checked = s.copyVideo !== false;
  $('sForce').checked = !!s.forceTranscode;
  $('sSubSize').value = s.subSize; paintRange($('sSubSize'));
  $('sSubSizeVal').textContent = Math.round(s.subSize * 100) + '%';
  $('sSubBg').checked = !!s.subBackground;
  $('osKey').value = s.osApiKey || '';
  $('osLangs').value = s.subLanguages || 'ro,en';
  renderOs();
}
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
  $('osWho').textContent = st.user ? `Conectat ca ${st.user}` + (st.remaining != null ? ` · ${st.remaining} descărcări rămase` : '') : '';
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
    ? `Conectat ca ${st.user}` + (st.remaining != null ? ` · ${st.remaining} descărcări rămase azi` : '')
    : 'Fără cont, OpenSubtitles permite doar câteva descărcări pe zi.';
}
async function openSubSearch(file) {
  closePops();
  osState.file = file;
  const st = await api.invoke('os:status');
  $('osFor').textContent = file.split(/[\\/]/).pop();
  $('osQuery').value = '';
  $('osQuery').placeholder = 'Titlu (gol = după numele fișierului)';
  $('osQLangs').value = st.languages || 'ro,en';
  $('osResults').innerHTML = '';
  renderQuota(st);
  $('osDialog').showModal();
  if (!st.hasKey) { $('osMsg').textContent = 'Adaugă mai întâi cheia API în Setări, la OpenSubtitles.'; return; }
  runSubSearch();
}
async function runSubSearch() {
  const msg = $('osMsg'), list = $('osResults');
  msg.textContent = 'Caut…';
  list.innerHTML = '';
  try {
    const q = $('osQuery').value.trim();
    const r = await api.invoke('os:search', { file: osState.file, query: q || null, languages: $('osQLangs').value });
    if (!q && r.query) $('osQuery').placeholder = r.query;
    renderQuota(r.status);
    const exact = r.items.filter((i) => i.hashMatch).length;
    msg.textContent = r.items.length
      ? `${r.items.length} rezultate` + (exact ? `, dintre care ${exact} făcute exact pentru fișierul tău (deja sincronizate)` : '') + '.'
      : 'Nimic găsit. Încearcă alt titlu sau alte limbi.';
    for (const it of r.items) {
      const li = h('li');
      const rel = h('span', 'rel', it.release);
      rel.title = it.release + (it.title ? '\n' + it.title : '');
      [[it.hashMatch, 'match', 'potrivire exactă'], [it.hearingImpaired, '', 'pentru surzi'], [it.machine, 'warn', 'traducere automată'], [it.parts > 1, 'warn', `${it.parts} părți`]]
        .forEach(([on, cls, text]) => { if (on) rel.appendChild(h('span', 'tag ' + cls, text)); });
      const btn = h('button', 'btn small primary', 'Descarcă');
      btn.type = 'button';
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'Descarc…';
        try {
          const d = await api.invoke('os:download', { file: osState.file, fileId: it.fileId, language: it.language });
          renderQuota(d.status);
          toast('Subtitrare salvată lângă film: ' + d.path.split(/[\\/]/).pop(), 'info', 4000);
          $('osDialog').close();
        } catch (e) { btn.disabled = false; btn.textContent = 'Descarcă'; msg.textContent = cleanErr(e); }
      };
      li.append(h('span', 'lang', it.language), rel, h('span', 'meta', it.downloads.toLocaleString('ro-RO') + ' descărcări'), btn);
      list.appendChild(li);
    }
  } catch (e) { msg.textContent = cleanErr(e); }
}
$('osForm').addEventListener('submit', (e) => { if (e.submitter && e.submitter.value === 'search') { e.preventDefault(); runSubSearch(); } });

// ---------- evenimente din aplicație ----------
api.on('devices', (d) => { state.devices = d; renderDevices(); if (state.view === 'home') renderHero(); });
api.on('library', (l) => { state.library = l; render(); });
api.on('nowPlaying', (np) => { state.np = np; renderPlayer(); renderDevices(); if (!$('avPop').hidden) renderAv(); render(); });
api.on('status', (st) => {
  const prev = state.status.state;
  state.status = { ...state.status, message: undefined, ...st };
  if (st.state === 'ERROR' || st.state === 'DISCONNECTED') { if (st.message) toast(st.message, 'err'); }
  if (st.state === 'IDLE' && !state.np) state.status = { state: 'IDLE' };
  renderPlayer();
  if (prev !== state.status.state) renderDevices();
  if (state.view === 'home' && state.np) renderHero();
});
api.on('volume', (v) => {
  if (!v) return;
  state.volume = v;
  if (document.activeElement !== vol) { vol.value = Math.round((v.level || 0) * 100); paintRange(vol); }
  $('muteIcon').setAttribute('href', v.muted ? '#i-mute' : '#i-vol');
});
api.on('encoder', (e) => {
  $('sEncoder').textContent = ({ h264_nvenc: 'NVIDIA NVENC (placa video)', h264_qsv: 'Intel Quick Sync (placa video)', h264_amf: 'AMD AMF (placa video)', libx264: 'x264 (procesor)' })[e] || e;
});
api.on('log', (line) => { const el = $('log'); el.textContent = (el.textContent + new Date().toLocaleTimeString('ro-RO') + '  ' + line + '\n').slice(-20000); });
api.on('toast', (msg) => toast(msg, 'info', 7000));
api.on('ocr', (o) => {
  if (o.error) return toast('Recunoașterea subtitrării a eșuat: ' + o.error, 'err');
  if (o.done) return toast('Subtitrarea e gata. O pornesc pe televizor…', 'info', 4000);
  toast(`Citesc subtitrarea din imagini… ${o.pct}%`, 'info', 120000);
});
api.on('queue', () => {});

// ---------- pornire ----------
(async () => {
  const init = await api.invoke('init');
  Object.assign(state, { devices: init.devices, settings: init.settings, np: init.nowPlaying, library: init.library });
  if (init.status) state.status = init.status;
  $('version').textContent = `Trully ${init.version}`;
  renderDevices(); renderPlayer(); render();
  paintRange(vol);
})();
