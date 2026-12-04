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
  // aceeași imagine, deja încărcată: nu o mai stingem și aprindem din nou
  if (img.dataset.want === `${file}|${t}` && img.classList.contains('ready')) return;
  img.classList.remove('ready');
  img.dataset.want = `${file}|${t}`;
  const cached = frames.get(frameKey(file, t, width));
  if (typeof cached === 'string' && !img.isConnected) {
    setImg(img, cached);
    img.classList.add('ready');
    return;
  }
  frameUrl(file, t, width).then((url) => {
    if (!url || img.dataset.want !== `${file}|${t}`) return;
    img.onload = () => img.classList.add('ready');
    setImg(img, url);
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
    setImg(img, url);
  });
}
const keptImgs = new Map();
function keptImg(key) {
  let img = keptImgs.get(key);
  if (!img) { img = h('img'); img.alt = ''; keptImgs.set(key, img); }
  return img;
}
function loadTmdbImg(img, id, fallback, onReady) {
  if (img.dataset.want === 'tmdb|' + id) return;
  img.classList.remove('ready');
  img.dataset.want = 'tmdb|' + id;
  tmdbUrl(id).then((url) => {
    if (img.dataset.want !== 'tmdb|' + id) return;
    if (!url) { if (fallback) fallback(); return; }
    img.onload = () => { img.classList.add('ready'); if (onReady) onReady(img); };
    setImg(img, url);
  });
}
// cadrul unui episod de la TMDB, descărcat doar când apare pe ecran
const stillUrls = new Map();
function loadStill(img, p, fallback) {
  if (img.dataset.want === 'still|' + p) return;
  img.classList.remove('ready');
  img.dataset.want = 'still|' + p;
  if (!stillUrls.has(p)) stillUrls.set(p, api.invoke('tmdb:still', p).catch(() => null));
  stillUrls.get(p).then((url) => {
    if (img.dataset.want !== 'still|' + p) return;
    if (!url) { stillUrls.delete(p); if (fallback) fallback(); return; }
    img.onload = () => img.classList.add('ready');
    setImg(img, url);
  });
}
// Imaginile de pe disc (trully-img://) se încarcă cu CORS, ca citirea culorii din canvas să meargă.
function setImg(img, url) {
  if (url && url.startsWith('trully-img:')) img.crossOrigin = 'anonymous';
  img.src = url;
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
// „acum 3 zile”: cât de demult am văzut un dispozitiv
function ago(t) {
  if (!t) return '';
  const days = Math.floor((Date.now() - t) / 86400e3);
  return days <= 0 ? tr("azi") : days === 1 ? tr("ieri") : tr("acum {} zile", days);
}
// televizorul cu aplicația Trully, ținut minte, care nu răspunde acum
function sleepingLine(dev) {
  if (dev.otherNetwork) return tr("Aplicația Trully · ținut minte din altă rețea, nu e aici");
  return dev.lastSeen ? tr("Aplicația Trully · văzut {} · o pornesc când trimiți un film", ago(dev.lastSeen)) : tr("Aplicația Trully · o pornesc când trimiți un film");
}
// Redare simultană: ce se vede în dreptul unui dispozitiv bifat
function mirrorLine(dev) {
  const m = (state.mirrors || []).find((x) => x.id === dev.id);
  if (!m || m.state === 'IDLE') return { text: tr("Simultan · pornește odată cu filmul"), cls: 'd-mirror-line' };
  if (m.error || m.state === 'ERROR') return { text: tr("Simultan · nu merge: {}", m.error || ''), cls: 'd-mirror-err' };
  if (m.state === 'LOADING' || m.state === 'BUFFERING') return { text: tr("Simultan · pornește…"), cls: 'd-mirror-line' };
  if (m.state === 'PAUSED') return { text: tr("Simultan · pe pauză"), cls: 'd-mirror-line' };
  if (m.drift == null) return { text: tr("Simultan · pornit"), cls: 'd-mirror-line' };
  const d = Math.abs(m.drift);
  return { text: d < 0.6 ? tr("Simultan · sincronizat") : tr("Simultan · decalaj {} s", d.toFixed(1)), cls: 'd-mirror-line' };
}
const mirrorList = () => (state.settings.mirrorDevices || []).filter((id) => state.devices.some((x) => x.id === id));
const currentDevice = () => state.devices.find((d) => d.id === state.settings.lastDevice || (d.castId && d.castId === state.settings.lastDevice)) || state.devices[0] || null;
function renderDevices() {
  const d = currentDevice();
  if (state.remotePaired) renderRemote();
  const extra = d ? mirrorList().filter((id) => id !== d.id && id !== d.castId && !state.devices.some((x) => x.id === d.id && x.castId === id)).length : 0;
  $('deviceName').textContent = d ? d.name + (extra ? ' +' + extra : '') : tr("Caut televizoare…");
  $('deviceBtn').querySelector('svg:not(.sm) use').setAttribute('href', d && (d.local || d.native) ? '#i-pc' : '#i-tv');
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
    b.appendChild(icon(dev.local || dev.native ? 'pc' : /speaker|mini|nest|audio/i.test(dev.model) ? 'speaker' : 'tv'));
    const t = h('span');
    // un film rulează pe alt dispozitiv: clicul îl mută aici, din același punct
    const moveHere = !!(state.np && state.np.deviceId && state.np.deviceId !== dev.id);
    const model = dev.missing ? tr("Nu răspunde acum. Verifică să fie pornit.") : dev.local ? tr("Redă în fereastra Trully") : dev.native ? (dev.needsMpv ? tr("Sunet neschimbat spre receiver · prima dată descarcă mpv (~34 MB)") : tr("Pe tot ecranul, sunetul neschimbat spre receiver (HDMI)")) : dev.trullyTv && dev.castId && !dev.paired ? tr("Aplicația Trully · alege-l ca s-o asociezi")
          : dev.trullyTv && dev.castId ? tr("Aplicația Trully · dacă nu pornește, Chromecast") : dev.trullyTv ? (dev.sleeping ? sleepingLine(dev) : tr("Aplicația Trully de pe televizor")) : dev.dlna ? [tr("Televizor DLNA"), dev.model].filter(Boolean).join(' · ') : dev.group ? tr("Grup de boxe") : dev.model === 'manual' ? tr("Adăugat după IP · {}", dev.address) : dev.model;
    // un dispozitiv care redă simultan arată starea lui în loc de model
    const canMirror = !dev.local && !dev.native && !dev.otherNetwork && !dev.missing && !!d && dev.id !== d.id && dev.castId !== d.id && d.castId !== dev.id;
    const mirrorOn = canMirror && (state.settings.mirrorDevices || []).includes(dev.id);
    const ml = mirrorOn ? mirrorLine(dev) : null;
    t.append(h('span', 'd-name', dev.name), h('span', 'd-model' + (moveHere && !ml ? ' d-move' : '') + (ml ? ' ' + ml.cls : ''), ml ? ml.text : moveHere ? tr("Mută filmul aici") : model));
    b.append(t, icon('check', 'check'));
    b.querySelector('.check').style.visibility = d && d.id === dev.id ? 'visible' : 'hidden';
    b.onclick = async () => {
      // ținut minte din altă rețea: nu-l putem porni de aici, deci nu-l alegem
      if (dev.otherNetwork) { toast(tr("{} e în altă rețea. Leagă calculatorul la aceeași rețea cu el.", dev.name), 'info', 5000); return; }
      state.settings = await api.invoke('settings:set', { lastDevice: dev.id });
      renderDevices(); renderHome(); closePops();
      if (dev.trullyTv && !dev.paired) { beginTvAppPairing(dev.id); return; }
      if (dev.native && dev.needsMpv) { askInstallMpv(); return; }
      if (moveHere) {
        toast(tr("Mut filmul pe {}…", dev.name), 'info', 3000);
        api.invoke('play:move', dev.id).catch((e) => toast(cleanErr(e), 'err'));
      }
    };
    li.appendChild(b);
    if (canMirror) {
      const mb = h('button', 'd-mirror' + (mirrorOn ? ' on' : ''));
      mb.type = 'button';
      mb.setAttribute('aria-pressed', String(mirrorOn));
      mb.title = mirrorOn ? tr("Nu mai reda și pe {}", dev.name) : tr("Redă același film și pe {}", dev.name);
      mb.setAttribute('aria-label', mb.title);
      mb.appendChild(icon(mirrorOn ? 'check' : 'plus'));
      mb.onclick = async (ev) => {
        ev.stopPropagation();
        try {
          const r = await api.invoke('mirror:toggle', { deviceId: dev.id, on: !mirrorOn });
          state.settings.mirrorDevices = r.mirrorDevices;
          state.mirrors = r.mirrors;
          renderDevices();
          if (!mirrorOn && !state.np) toast(tr("Pe {} se va reda și filmul pe care îl pornești acum.", dev.name), 'info', 4000);
        } catch (e) { toast(cleanErr(e), 'err'); }
      };
      li.classList.add('has-mirror');
      li.appendChild(mb);
    }
    // ținut minte dintr-o rețea în care nu mai ești: arătat estompat, ca să nu pară găsit acum
    li.classList.toggle('away', !!(dev.otherNetwork || dev.missing));
    if (dev.forgettable) {
      li.classList.add('forgettable');
      const f = h('button', 'd-forget');
      f.type = 'button';
      f.title = tr("Scoate din listă");
      f.setAttribute('aria-label', tr("Scoate {} din listă", dev.name));
      f.appendChild(icon('close'));
      f.onclick = async (ev) => {
        ev.stopPropagation();
        try { state.devices = await api.invoke('devices:forget', dev.id); state.settings = await api.invoke('init').then((r) => r.settings).catch(() => state.settings); renderDevices(); }
        catch (e) { toast(cleanErr(e), 'err'); }
      };
      li.appendChild(f);
    }
    list.appendChild(li);
  }
  const foot = $('mirrorFoot');
  if (foot) foot.hidden = !(state.np && mirrorList().some((id) => !d || id !== d.id));
  const lead = state.np ? (state.mirrors || []).find((x) => x.follow) : null;
  $('mirrorTrim').hidden = !lead;
  if (lead) {
    $('mirrorTrimText').textContent = tr("Corecție {}: {} s", lead.name, lead.offset.toLocaleString(locale(), { minimumFractionDigits: 1 }));
    for (const [id, step] of [['mirrorLess', -1], ['mirrorMore', 1]]) {
      $(id).onclick = async () => { state.mirrors = await api.invoke('mirror:offset', { deviceId: lead.id, step }); renderDevices(); };
    }
  }
  // pasul de la prima pornire
  const step = $('stepTv');
  const tvs = state.devices.filter((x) => !x.local && !x.native && !x.sleeping);
  const tv = d && tvs.includes(d) ? d : tvs[0];
  step.classList.toggle('ok', !!tv);
  $('stepTvText').textContent = tv ? tr("Am găsit {}{}. Îl alegi din colțul de sus.", tv.name, tvs.length > 1 ? tr(" și încă {}", tvs.length - 1) : '')
    : tr("Caut în rețea un televizor (Chromecast / Google TV, DLNA sau aplicația Trully TV). Până îl găsesc, filmele rulează aici, pe calculator.");
}

// ---------- navigare ----------
function go(view, opts = {}) {
  // ținem minte de unde am intrat într-un serial, ca „Înapoi” să ducă acolo
  if (view === 'series' && state.view !== 'series' && state.view !== 'player') state.prevView = state.view;
  // ținem minte și pagina (și cât era derulată) de pe care a pornit filmul, ca „Înapoi” din player să ducă acolo
  if (view === 'player' && state.view !== 'player') state.beforePlayer = { view: state.view, scroll: $('views').scrollTop };
  state.view = view;
  if (opts.seriesKey) { state.seriesKey = opts.seriesKey; state.season = null; }
  for (const v of ['home', 'library', 'series', 'torrents', 'player']) $('view-' + v).hidden = v !== view;
  document.body.classList.toggle('in-player', view === 'player');
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === (view === 'series' ? '' : view))));
  render();
  $('views').scrollTop = 0;
}
function render() {
  if (state.view === 'home') renderHome();
  else if (state.view === 'library') renderLibrary();
  else if (state.view === 'torrents') renderTorrents();
  else if (state.view === 'player') return;
  else renderSeries();
}

// ---------- pornire ----------
// La clic, bara de jos apare pe loc cu filmul ales („Pornesc…”), până răspunde Trully.
let pvStarting = false; // am deschis playerul la clic, iar filmul încă n-a sosit
// pornirea s-a oprit (eroare, Stop, refuz): închidem playerul deschis degeaba
function abandonStart() {
  if (!pvStarting) return;
  pvStarting = false;
  $('pvWait').hidden = true;
  if (state.view === 'player') leavePlayer();
}
// Titlul unui fișier, cum îl arătăm: „Serial · S01E02” sau titlul filmului; numele fișierului doar ca rezervă.
function displayTitle(file, fallback) {
  const e = file ? entryFor(file) : null;
  if (e) return e.kind === 'episode' ? `${(e.meta && e.meta.title) || e.series} · ${e.code}` : ((e.meta && e.meta.title) || e.title);
  return fallback || (file ? file.split(/[\\/]/).pop() : '');
}
function showStarting(file, title, deviceId) {
  const name = title || displayTitle(file);
  state.status = { state: 'LOADING', title: name, file, message: tr("Pornesc…") };
  renderPlayer();
  syncRowPlayButtons();
  if (state.view === 'home') renderHero();
  // pe acest calculator: deschidem playerul pe loc, cu „Pornesc…” și apoi progresul torrentului pe el,
  // ca filmul să apară acolo (nu în spatele paginii pe care ai ajuns între timp)
  if (deviceId === 'local') {
    pvStarting = true;
    if (pv.ended || pv.paused) pvReset(); // filmul de dinainte nu mai rulează în spate
    $('pvTitle').textContent = name;
    $('pvWaitText').textContent = tr("Pornesc…");
    $('pvWait').hidden = false;
    if (state.view !== 'player') go('player');
  }
}
async function playFile(file, fromStart = false) {
  const d = currentDevice();
  if (!d) { toast(tr("Alege mai întâi televizorul, din colțul de sus."), 'err'); openDevicePop(); return; }
  const before = state.status;
  showStarting(file, null, d.id);
  try { await api.invoke('play:file', { file, deviceId: d.id, fromStart }); }
  catch (e) { if (state.status.state === 'LOADING' && state.status.file === file) { state.status = before; renderPlayer(); } abandonStart(); toast(cleanErr(e), 'err'); }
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
  const nothing = !(series.length || movies.length || !$('hero').hidden);
  // Nimic început: primele seriale nevăzute și filmele nevăzute, ca primul episod să fie la un clic.
  // Doar când totul e văzut rămâne mesajul care trimite în Bibliotecă.
  const pick = nothing ? [
    ...lib.series.filter((s) => s.next && s.watchedCount < s.episodes.length).slice(0, 4).map(seriesTile),
    ...lib.movies.filter((m) => !m.watched).slice(0, 4).map(movieTile),
  ].slice(0, 8) : [];
  const hp = $('homePick');
  hp.innerHTML = '';
  pick.forEach((t) => hp.appendChild(t));
  hp.hidden = !pick.length;
  $('pickHead').hidden = !pick.length;
  $('homeNothing').hidden = !nothing || !!pick.length;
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
    // la fel ca butonul din bara de jos: reluat pe acest calculator, filmul revine în față
    prim.onclick = () => $('playBtn').click();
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
  $('heroEpisodes').onclick = () => openSeries(key);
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
  const t = null; // cadru fix: imaginea nu se schimbă cât rulează filmul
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
// Un serial venit dintr-un torrent se deschide pe pagina torrentului, unde sunt toate episoadele
// (în Bibliotecă ajung doar cele descărcate). Când serialul are câte un torrent pe sezon, îl deschidem
// pe cel cu episodul la care ești: cel care rulează, apoi cel de continuat, apoi cel văzut ultimul;
// abia la egalitate contează câte episoade are. Dacă Biblioteca are episoade pe care niciun torrent
// nu le are (din alte surse), deschidem pagina serialului din Bibliotecă.
const seriesKeyNorm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const normPath = (p) => String(p).replace(/\\/g, '/').toLowerCase();
function torrentOfSeries(key) {
  const s = (state.library.series || []).find((x) => x.key === key);
  if (!s) return null;
  const files = new Set(s.episodes.map((e) => normPath(e.file)));
  const nextFile = s.next ? normPath(s.next.file) : null;
  const covered = new Set();
  let best = null;
  let bestScore = null;
  for (const t of state.torrents || []) {
    const mine = t.items.filter((it) => files.has(normPath(it.file)) || (it.kind === 'episode' && seriesKeyNorm(it.series) === key));
    if (!mine.length) continue;
    const eps = new Set(mine.map((it) => it.code || it.file));
    eps.forEach((c) => covered.add(c));
    const score = [
      mine.some((it) => it.playing) ? 1 : 0,
      nextFile && mine.some((it) => normPath(it.file) === nextFile) ? 1 : 0,
      Math.max(0, ...mine.map((it) => it.lastAt || 0)),
      eps.size,
    ];
    const i = bestScore ? score.findIndex((v, j) => v !== bestScore[j]) : 0;
    const better = !bestScore || (i >= 0 && score[i] > bestScore[i]);
    if (better) { best = t; bestScore = score; }
  }
  const inLibrary = new Set(s.episodes.map((e) => e.code || e.file));
  const allThere = [...inLibrary].every((c) => covered.has(c));
  return best && allThere ? best : null;
}
// Serialul unui torrent (pentru a găsi celelalte sezoane, venite în alte torrente)
const torrentSeriesKey = (t) => {
  const e = t && t.kind === 'series' && t.items.find((x) => x.kind === 'episode' && x.series);
  return e ? seriesKeyNorm(e.series) : null;
};
function openSeries(key) {
  const t = torrentOfSeries(key);
  if (!t) { go('series', { seriesKey: key }); return; }
  // „Înapoi” de pe pagina torrentului duce înapoi aici, nu în lista de torrente
  state.torFrom = state.view === 'torrents' ? null : { view: state.view, scroll: $('views').scrollTop };
  state.torrentOpen = t.infoHash;
  state.torSeason = null;
  go('torrents');
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function tileBase(file, t, menuItems, entry) {
  const b = h('div', 'tile');
  b.tabIndex = 0;
  b.setAttribute('role', 'button');
  const f = h('div', 'frame');
  // imaginea cardului se păstrează între redesenări (de exemplu la clic pe un film de pe Acasă):
  // altfel fiecare card pornea iar de la transparent și toată pagina „clipea”
  const img = keptImg('tile|' + state.view + '|' + file + '|' + t);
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

// filmul curent rulează pe calculator (fereastra Trully sau sunet direct), nu pe un televizor
function playingHere() {
  const id = state.np && state.np.deviceId;
  if (id === 'local' || id === 'native') return true;
  const d = id && state.devices.find((x) => x.id === id);
  return !!(d && (d.local || d.native));
}
function seriesTile(s) {
  const target = s.next || s.episodes[s.episodes.length - 1];
  const { b, f } = tileBase(target.file, null, () => [
    [tr("Toate episoadele"), () => openSeries(s.key)],
    [tr("Marchează tot ca văzut"), () => api.invoke('library:watched', { files: s.episodes.map((e) => e.file), watched: true })],
    [tr("Arată în folder"), () => api.invoke('library:reveal', target.file)],
    [tr("Scoate din bibliotecă"), () => api.invoke('library:hide', s.episodes.map((e) => e.file))],
  ], s);
  const done = s.watchedCount === s.episodes.length;
  const live = state.np && s.episodes.find((ep) => ep.file === state.np.file);
  b.classList.toggle('playing', !!live);
  const badge = live ? h('span', 'badge live', playingHere() ? tr("Rulează pe calculator · {}", live.code) : tr("Rulează pe TV · {}", live.code))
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
  b.onclick = () => openSeries(s.key);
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
  if (playing) f.appendChild(h('span', 'badge live', playingHere() ? tr("Rulează pe calculator") : tr("Rulează pe TV")));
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
// Plăcile se refolosesc: una se reface doar dacă s-a schimbat ce arată (titlul, imaginea, progresul,
// filmul care rulează acum). Biblioteca se actualizează des la prima scanare (durate, imagini TMDB),
// iar refacerea întregii grile la fiecare actualizare reîncărca toate imaginile și sacada derularea.
const libTiles = new Map(); // cheie -> { sig, el }
function libTile(key, item, extra, make) {
  // extra: ce arată placa în afară de element (episodul care rulează, filmul ales sus pe Acasă)
  const sig = JSON.stringify(item) + '|' + extra;
  const hit = libTiles.get(key);
  if (hit && hit.sig === sig) return hit.el;
  const el = make(item);
  libTiles.set(key, { sig, el });
  return el;
}
function renderLibrary() {
  const lib = state.library;
  const q = state.search.toLowerCase();
  const grid = $('libGrid');
  const npFile = state.np && state.np.file;
  const tiles = [];
  const used = new Set();
  if (state.filter !== 'movies') for (const s of lib.series) if (!q || s.title.toLowerCase().includes(q)) {
    const key = 's:' + s.key;
    used.add(key);
    const live = npFile && s.episodes.some((ep) => ep.file === npFile) ? npFile : '';
    tiles.push(libTile(key, s, live, seriesTile));
  }
  if (state.filter !== 'series') for (const m of lib.movies) if (!q || m.title.toLowerCase().includes(q)) {
    const key = 'm:' + m.file;
    used.add(key);
    tiles.push(libTile(key, m, `${npFile === m.file}|${heroShows(m.file)}`, movieTile));
  }
  for (const k of libTiles.keys()) if (!used.has(k)) libTiles.delete(k);
  // doar dacă s-a schimbat ceva: plăcile păstrate rămân aceleași elemente (imaginile nu se reîncarcă)
  const same = tiles.length === grid.children.length && tiles.every((el, i) => grid.children[i] === el);
  if (!same) {
    // focusul de la tastatură rămâne pe placa pe care era, dacă placa a rămas
    const focused = document.activeElement;
    grid.replaceChildren(...tiles);
    if (focused && focused !== document.activeElement && grid.contains(focused)) focused.focus({ preventScroll: true });
  }
  const n = tiles.length;
  $('libNone').hidden = n > 0 || (!lib.series.length && !lib.movies.length);
  $('libNone').textContent = q ? tr("Nimic nu se potrivește căutării.") : '';
  const roots = $('rootList');
  roots.innerHTML = '';
  const infoOf = new Map((lib.rootInfo || []).map((x) => [x.path, x]));
  for (const r of lib.roots) {
    const li = h('li');
    const info = infoOf.get(r);
    li.appendChild(icon(info && info.network ? 'nas' : 'folder'));
    li.appendChild(h('span', null, r));
    if (info && info.network) {
      const label = { ok: tr("în rețea · {} fișiere", info.count), offline: tr("nu răspunde"), denied: tr("acces refuzat"), checking: tr("se verifică…") }[info.state] || '';
      li.appendChild(h('em', 'root-state' + (info.state === 'offline' || info.state === 'denied' ? ' warn' : ''), label));
    }
    const x = h('button', 'icon-btn sm');
    x.title = tr("Nu mai urmări acest folder");
    x.setAttribute('aria-label', tr("Nu mai urmări acest folder"));
    x.appendChild(icon('close'));
    x.onclick = () => api.invoke('library:removeRoot', r);
    li.appendChild(x);
    roots.appendChild(li);
  }
  for (const sv of lib.servers || []) {
    const li = h('li');
    li.appendChild(icon('media'));
    li.appendChild(h('span', null, sv.name + ' · ' + (sv.kind === 'plex' ? 'Plex' : 'Jellyfin')));
    const label = { ok: tr("{} titluri", sv.count), offline: tr("nu răspunde"), denied: tr("fără acces: conectează din nou"), checking: tr("se verifică…") }[sv.state] || '';
    li.appendChild(h('em', 'root-state' + (sv.state === 'offline' || sv.state === 'denied' ? ' warn' : ''), label));
    const x = h('button', 'icon-btn sm');
    x.title = tr("Scoate serverul din bibliotecă");
    x.setAttribute('aria-label', tr("Scoate serverul din bibliotecă"));
    x.appendChild(icon('close'));
    x.onclick = () => api.invoke('srv:remove', sv.id);
    li.appendChild(x);
    roots.appendChild(li);
  }
  if (!lib.roots.length && !(lib.servers || []).length) roots.appendChild(h('li', null, tr("Niciun folder încă.")));
}

// ---------- serial ----------
function renderSeries() {
  const s = state.library.series.find((x) => x.key === state.seriesKey);
  if (!s) { go('library'); return; }
  const m = s.meta;
  $('seriesTitle').textContent = (m && m.title) || s.title;
  // imaginea serialului (TMDB) sus, ca pe pagina unui torrent; ea luminează și camera
  $('seriesHero').classList.toggle('has-art', !!(m && m.image));
  const bd = $('seriesBackdrop');
  if (m && m.image) {
    if (bd.dataset.want === 'tmdb|' + m.image) { if (bd.classList.contains('ready')) glowFrom(bd); }
    else loadTmdbImg(bd, m.image, null, glowFrom);
  } else { bd.removeAttribute('src'); bd.dataset.want = ''; bd.classList.remove('ready'); }
  const facts = $('seriesFacts');
  facts.innerHTML = '';
  if (m) {
    const parts = [m.year, (m.genres || []).join(', ')].filter(Boolean).map(esc);
    if (m.rating) parts.push(`<span class="star">★</span> ${esc(m.rating.toLocaleString(locale()))}`);
    facts.innerHTML = parts.join('  ·  ');
  }
  $('seriesOverview').textContent = (m && m.overview) || '';
  // fără imagine TMDB: lumina camerei vine din episodul care urmează
  const lightFrom = s.next || s.episodes[0];
  if (!(m && m.image) && renderSeries.lit !== lightFrom.file) {
    renderSeries.lit = lightFrom.file;
    frameUrl(lightFrom.file, null, 480).then((url) => {
      if (!url) return;
      const im = new Image();
      im.onload = () => glowFrom(im);
      setImg(im, url);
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
    loadFrame(img, e.file, null, 320);
    const stc = h('div', 'ep-state');
    if (playingFile === e.file) stc.textContent = tr("Pe televizor acum");
    else if (e.watched) { stc.append(icon('check', 'sm'), document.createTextNode(tr("Văzut"))); }
    else if (e.position) { const bar = h('span', 'bar'); const bi = h('i'); bi.style.width = `${e.duration ? (e.position / e.duration) * 100 : 0}%`; bar.appendChild(bi); stc.append(document.createTextNode(tr("Rămas la {}", fmt(e.position))), bar); }
    else if (s.next && s.next.file === e.file) stc.textContent = tr("Urmează");
    const pb = h('button', 'ep-play');
    pb.setAttribute('aria-label', tr("Pornește {}", e.code));
    pb.appendChild(icon('play'));
    rowPlayButton(pb, playingFile === e.file, () => playFile(e.file));
    r.append(th, h('span', 'ep-code', e.code), h('span', 'ep-name', e.epTitle || tr("Episodul {}", e.episode)), h('span', 'num', e.duration ? dur(e.duration) : ''), stc, pb);
    selectableRow(r, e.file, () => playFile(e.file));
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
  renderNextPrompt();
  document.body.classList.toggle('has-player', show);
  if (!show) return;
  // cât se pregătește alt film, bara arată deja filmul nou
  const startingFile = loading && st.file && (!np || np.file !== st.file) ? st.file : null;
  const e = startingFile ? entryFor(startingFile) : np && np.entry;
  $('npTitle').textContent = e ? (e.kind === 'episode' ? `${e.series} · ${e.code}` : e.title) : (st.title || '');
  const stEl = $('npState');
  const busy = loading || st.state === 'BUFFERING';
  stEl.className = busy ? 'busy' : '';
  const MODE = { direct: tr("fișierul merge direct"), copy: tr("video copiat"), hls: tr("conversie din mers"), ts: np && np.tsCopy ? tr("video copiat") : tr("conversie din mers"), surround: np && np.audioLabel, native: np && np.audioLabel };
  if (loading) stEl.textContent = st.message || (state.changingAudio ? tr("Schimb pista audio…") : tr("Pornește pe televizor…"));
  else if (np) {
    const where = np.device ? tr(np.viaCast ? "pe {} prin Chromecast" : "pe {}", np.device) : '';
    const what = { PLAYING: tr("În redare"), PAUSED: tr("Pe pauză"), BUFFERING: tr("Se încarcă"), IDLE: tr("Oprit") }[st.state] || '';
    const tor = state.torrent && state.torrent.name === np.name && !state.torrent.done
      ? tr("torrent {}% · ↓ {} MB/s · {} surse", Math.floor(state.torrent.progress * 100), mb(state.torrent.down), state.torrent.peers) : null;
    stEl.textContent = [`${what} ${where}`.trim(), tor || state.dolbyProgress || MODE[np.mode]].filter(Boolean).join(' · ');
  }
  stEl.title = stEl.textContent;
  if (e && !startingFile && state.view === 'player') $('pvTitle').textContent = displayTitle(np && np.file);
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
    ts: np && np.tsCopy ? tr("Imaginea merge neschimbată; Trully convertește doar sunetul.") : tr("Trully convertește fișierul din mers pentru televizor."),
    surround: tr("Sunetul {} merge spre soundbar.", np && np.audioLabel),
  };
  $('avMode').textContent = np ? MODE[np.mode] || '' : '';
  // întârzierea sunetului: se aplică doar când Trully convertește fluxul
  const delay = np ? np.audioDelay || 0 : 0;
  const shiftable = !!np && ['hls', 'copy', 'ts'].includes(np.mode);
  $('adVal').textContent = `${delay > 0 ? '+' : ''}${delay} ms`;
  $('adMinus').disabled = $('adPlus').disabled = !np;
  $('adHint').textContent = !np ? '' : shiftable
    ? tr("Se ține minte pentru {}. Plus: sunetul vine mai târziu; minus: mai devreme.", np.device || '')
    : tr("Filmul merge direct pe dispozitiv, deci Trully nu poate muta sunetul. Folosește sincronizarea A/V din setările televizorului, sau reglajul se aplică de la următorul film convertit.");
  const s = $('subSel');
  s.innerHTML = '';
  (np ? np.subtitles : []).forEach((t) => { const o = h('option'); o.value = t.id; o.textContent = t.label; s.appendChild(o); });
  if (np) s.value = np.subtitle;
  renderDlnaPrefs();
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
// „Nu-mi apare televizorul”
async function runDiagnose() {
  closePops();
  const dlg = $('diagDialog');
  if (!dlg.open) dlg.showModal();
  $('diagVerdict').textContent = tr("Caut în rețea și verific… (câteva secunde)");
  $('diagVerdict').className = 'diag-verdict busy';
  $('diagList').innerHTML = '';
  $('diagAgain').disabled = true;
  try {
    const r = await api.invoke('devices:diagnose');
    $('diagVerdict').textContent = r.verdict;
    $('diagVerdict').className = 'diag-verdict ' + (r.ok ? 'ok' : 'warn');
    for (const c of r.checks) {
      const li = h('li', 'diag-' + c.state);
      li.append(h('span', 'diag-dot'), h('div', null));
      li.lastChild.append(h('b', null, c.title));
      if (c.text) li.lastChild.append(h('p', null, c.text));
      $('diagList').appendChild(li);
    }
  } catch (e) {
    $('diagVerdict').textContent = cleanErr(e);
    $('diagVerdict').className = 'diag-verdict warn';
  } finally { $('diagAgain').disabled = false; }
}
$('diagBtn').onclick = () => runDiagnose();
$('diagAgain').onclick = () => runDiagnose();
$('ipForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const btn = $('ipForm').querySelector('button');
    btn.disabled = true;
    btn.textContent = tr("Caut…");
    let id;
    try { id = await api.invoke('devices:add', $('ipInput').value.trim()); }
    finally { btn.disabled = false; btn.textContent = tr("Adaugă"); }
    state.devices = await api.invoke('devices:refresh');
    state.settings = await api.invoke('settings:set', { lastDevice: id });
    $('ipInput').value = '';
    renderDevices();
    const added = state.devices.find((d) => d.id === id);
    if (added && added.trullyTv && !added.paired) beginTvAppPairing(added.id);
  } catch (err) { toast(cleanErr(err), 'err'); }
};

// ---------- controale ----------
const seek = $('seek');
// Redă / pauză din bara de jos. Când reiei un film de pe acest calculator, playerul revine în față.
$('playBtn').onclick = () => {
  const action = ['PLAYING', 'BUFFERING'].includes(state.status.state) ? 'pause' : 'play';
  if (action === 'play' && state.np && state.np.device === tr("Acest calculator") && state.view !== 'player') go('player');
  api.invoke('control', { action });
};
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
  const needPair = !paired && soundbar && !!dev && !dev.local && !dev.native; // pe calculator sunetul iese din PC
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
let pairTvApp = null; // deviceId când asociem aplicația Trully de pe televizor
async function beginPairing(button) {
  const d = currentDevice();
  if (!d) return;
  button.disabled = true;
  try {
    await api.invoke('remote:pairStart', d.id);
    pairTvApp = null;
    $('pairCode').maxLength = 6;
    $('pairCode').pattern = '[0-9A-Fa-f]{6}';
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
// Aplicația Trully de pe televizor: codul de 4 cifre apare pe ecranul ei.
async function beginTvAppPairing(deviceId) {
  try {
    const { name } = await api.invoke('tvapp:pairStart', deviceId);
    pairTvApp = deviceId;
    $('pairCode').maxLength = 4;
    $('pairCode').pattern = '[0-9]{4}';
    $('pairCode').value = '';
    $('pairErr').textContent = '';
    $('pairFor').textContent = tr("Pe {}, în aplicația Trully, a apărut un cod de 4 cifre. Scrie-l aici.", name);
    if (!$('pairDialog').open) $('pairDialog').showModal();
    $('pairCode').focus();
  } catch (e) {
    toast(tr("Deschide aplicația Trully pe televizor și încearcă din nou."), 'err');
  }
}
api.on('tvapp:pair', ({ deviceId }) => beginTvAppPairing(deviceId));
$('pairForm').onsubmit = async (event) => {
  if (event.submitter?.value === 'close') { if (!pairTvApp) api.invoke('remote:pairCancel'); return; }
  event.preventDefault();
  const ok = $('pairOk');
  ok.disabled = true;
  try {
    if (pairTvApp) {
      await api.invoke('tvapp:pairFinish', { deviceId: pairTvApp, code: $('pairCode').value });
      pairTvApp = null;
      $('pairDialog').close();
      toast(tr("Gata, televizorul e asociat. Pornește din nou filmul."), 'info', 6000);
      return;
    }
    await api.invoke('remote:pairFinish', $('pairCode').value);
    $('pairDialog').close();
    toast(tr("Gata: volumul din Trully schimbă acum volumul soundbarului."), 'info', 5000);
  } catch (e) {
    $('pairErr').textContent = cleanErr(e);
  } finally {
    ok.disabled = false;
  }
};
$('pairDialog').addEventListener('cancel', () => { if (!pairTvApp) api.invoke('remote:pairCancel'); pairTvApp = null; });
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
// Televizor DLNA: subtitrarea separat sau în imagine și HDR, ținute minte pentru televizorul acesta
function renderDlnaPrefs() {
  const p = state.np && state.np.dlnaPrefs;
  $('dlnaPrefs').hidden = !p;
  if (!p) return;
  $('dlnaTitle').textContent = tr("Pe {}", state.np.device || tr("acest televizor"));
  $('dlnaSubs').value = p.subs;
  $('dlnaHdr').value = p.hdr;
  $('dlnaHdr').options[0].textContent = p.hdrAuto ? tr("Automat (da)") : tr("Automat (nu, convertește în SDR)");
  $('dlnaHdr').disabled = !!p.hdrLocked;
  const hints = [p.subs === 'separate'
    ? tr("Dacă nu vezi subtitrarea pe televizor, alege „În imagine”: apare pe orice televizor, dar filmul se convertește.")
    : tr("În imagine, subtitrarea apare pe orice televizor, dar tot filmul se convertește. Samsung o arată și trimisă separat.")];
  if (p.hdrLocked) hints.push(tr("HDR urmează acum setarea „Televizorul știe HEVC, HDR și MKV” din Setări."));
  else hints.push(tr("Dacă la un film HDR culorile par spălate, alege „Convertește în SDR”."));
  hints.push(tr("Subtitrările imagine (PGS, VobSub) se desenează oricum în imagine."));
  $('dlnaHint').textContent = hints.join(' ');
}
async function setDlnaPref(patch) {
  for (const id of ['dlnaSubs', 'dlnaHdr']) $(id).disabled = true;
  try {
    if (state.np && ['PLAYING', 'PAUSED', 'BUFFERING'].includes(state.status.state)) toast(tr("Repornesc filmul de unde era, cu noua alegere…"), 'info', 3000);
    const prefs = await api.invoke('dlna:prefs', patch);
    if (state.np) state.np.dlnaPrefs = prefs;
  } catch (e) { toast(cleanErr(e), 'err'); }
  finally { $('dlnaSubs').disabled = false; renderDlnaPrefs(); }
}
$('dlnaSubs').onchange = () => setDlnaPref({ subs: $('dlnaSubs').value });
$('dlnaHdr').onchange = () => setDlnaPref({ hdr: $('dlnaHdr').value });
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
// G / H: subtitrarea mai devreme / mai târziu cu 0,1 s; apăsările rapide se adună și filmul se reia o singură dată
let subNudge = 0;
let subNudgeTimer = 0;
function nudgeSubtitle(step) {
  if (!state.np || !state.np.subtitle || state.np.subtitle === 'none') return;
  subNudge = Math.round((subNudge + step) * 10) / 10;
  const target = Math.round(((state.np.subOffset || 0) + subNudge) * 10) / 10;
  toast(tr("Subtitrare: {} s", target.toLocaleString(locale(), { minimumFractionDigits: 1 })), 'info', 1500);
  clearTimeout(subNudgeTimer);
  subNudgeTimer = setTimeout(() => {
    subNudge = 0;
    api.invoke('subtitle:offset', target).catch((e) => toast(cleanErr(e), 'err'));
  }, 800);
}

// previzualizare la derulare
const thumbs = { pending: false, want: null, last: null };
async function pumpThumb() {
  if (thumbs.pending || thumbs.want == null) return;
  const want = thumbs.want; thumbs.want = null; thumbs.pending = true;
  try {
    const url = await api.invoke('thumb', want);
    // răspunsul vine pentru filmul cerut; dacă între timp s-a schimbat filmul, nu-l arătăm
    if (url && !$('preview').hidden && state.np && state.np.file === want.file) setImg($('previewImg'), url);
  } catch (_) {}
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
  const sec = Math.round(t / 2) * 2;
  const key = state.np.file + '|' + sec;
  if (key !== thumbs.last) {
    // alt film: scoatem imaginea veche până sosește cadrul filmului ăstuia
    if (!thumbs.last || !thumbs.last.startsWith(state.np.file + '|')) $('previewImg').removeAttribute('src');
    thumbs.last = key; thumbs.want = { file: state.np.file, t: sec }; pumpThumb();
  }
}
seek.addEventListener('mousemove', (e) => showPreview(e.clientX));
seek.addEventListener('mouseleave', () => { if (!state.seeking) $('preview').hidden = true; });
seek.addEventListener('change', () => setTimeout(() => { $('preview').hidden = true; }, 400));

// ---------- navigare și bibliotecă ----------
document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => { state.torFrom = null; go(t.dataset.view); }; });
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

// ---------- torrente ----------
const mb = (n) => (n / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 });
const size = (n) => (n >= 1e9 ? tr("{} GB", (n / 1e9).toLocaleString(undefined, { maximumFractionDigits: 1 })) : tr("{} MB", Math.round(n / 1e6)));
state.torrents = [];
state.torrentOpen = null; // infoHash-ul torrentului deschis în filă
state.torSeason = null;

// Din bară, din tragerea unui .torrent sau din lipirea unui magnet: fila Torrente, cu sursa deschisă.
function openTorrentDialog(source) {
  closePops();
  if (state.view !== 'torrents') go('torrents');
  state.torrentOpen = null;
  renderTorrents();
  if (source) { $('tSource').value = source; openTorrentSource(); }
  else $('tSource').focus();
}

async function openTorrentSource() {
  const source = $('tSource').value.trim();
  if (!source) { $('tErr').textContent = tr("Lipește un link magnet sau alege un fișier .torrent."); return; }
  const button = $('tOpen');
  button.disabled = true;
  button.textContent = tr("Caut surse…");
  $('tErr').textContent = '';
  try {
    const { infoHash } = await api.invoke('torrent:open', source);
    state.torrents = await api.invoke('torrent:saved');
    $('tSource').value = '';
    state.torrentOpen = infoHash;
    state.torSeason = null;
    if (state.view === 'torrents') renderTorrents();
  } catch (e) {
    $('tErr').textContent = cleanErr(e);
  } finally {
    button.disabled = false;
    button.textContent = tr("Deschide");
  }
}

$('tFile').onclick = async () => {
  const p = await api.invoke('torrent:pick');
  if (p) { $('tSource').value = p; openTorrentSource(); }
};
$('torForm').onsubmit = (event) => { event.preventDefault(); openTorrentSource(); };
$('torBack').onclick = () => {
  state.torrentOpen = null;
  const from = state.torFrom;
  state.torFrom = null;
  if (from) { go(from.view); $('views').scrollTop = from.scroll || 0; return; }
  renderTorrents();
  $('views').scrollTop = 0;
};

const isPlayingNow = () => ['PLAYING', 'BUFFERING', 'LOADING'].includes(state.status.state);
function rowPlayButton(pb, isCurrent, start) {
  if (!isCurrent) { pb.onclick = (ev) => { ev.stopPropagation(); start(); }; return; }
  pb.classList.add('now');
  const sync = () => {
    const on = isPlayingNow();
    pb.querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
    pb.setAttribute('aria-label', on ? tr("Pauză") : tr("Continuă"));
  };
  sync();
  pb.onclick = (ev) => { ev.stopPropagation(); api.invoke('control', { action: isPlayingNow() ? 'pause' : 'play' }); };
}
function syncRowPlayButtons() {
  const on = isPlayingNow();
  document.querySelectorAll('.ep-play.now').forEach((b) => {
    b.querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
    b.setAttribute('aria-label', on ? tr("Pauză") : tr("Continuă"));
  });
}
function selectableRow(r, key, play) {
  r.tabIndex = 0;
  r.setAttribute('aria-selected', String(state.selRow === key));
  r.classList.toggle('sel', state.selRow === key);
  r.onclick = () => {
    state.selRow = key;
    document.querySelectorAll('.ep-row.sel').forEach((x) => { x.classList.remove('sel'); x.setAttribute('aria-selected', 'false'); });
    r.classList.add('sel');
    r.setAttribute('aria-selected', 'true');
  };
  r.ondblclick = play;
  r.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); play(); } };
}
async function playTorrent(t, item, fromStart = false) {
  const d = currentDevice();
  if (!d) { toast(tr("Alege mai întâi televizorul, din colțul de sus."), 'err'); openDevicePop(); return; }
  const before = state.status;
  if (item.file) showStarting(item.file, item.name, d.id);
  try { await api.invoke('torrent:play', { infoHash: t.infoHash, index: item.index, deviceId: d.id, fromStart }); }
  catch (e) { if (state.status.state === 'LOADING' && state.status.file === item.file) { state.status = before; renderPlayer(); } abandonStart(); toast(cleanErr(e), 'err'); }
}

const pctOf = (x) => Math.floor((x || 0) * 100);
function torrentLive(t) {
  return t.active ? tr("↓ {} MB/s · {} surse", mb(t.active.down), t.active.peers) : '';
}

function renderTorrents() {
  const list = state.torrents || [];
  if (state.torrentOpen && !list.some((t) => t.infoHash === state.torrentOpen)) state.torrentOpen = null;
  $('torList').hidden = !!state.torrentOpen;
  $('torDetail').hidden = !state.torrentOpen;
  if (state.torrentOpen) { renderTorrentDetail(list.find((t) => t.infoHash === state.torrentOpen)); return; }
  const box = $('torCards');
  $('torNone').hidden = list.length > 0;
  // Cât se descarcă ceva, lista vine din nou în fiecare secundă. Păstrăm fiecare poster (același element)
  // și schimbăm în el doar ce s-a schimbat; altfel posterul de sub mouse era înlocuit la fiecare secundă
  // și „pâlpâia” (efectul de mărire la hover pornea mereu de la capăt).
  const old = new Map([...box.children].map((el) => [el.dataset.hash, el]));
  const want = list.map((t) => {
    const fresh = torrentPoster(t);
    fresh.dataset.hash = t.infoHash;
    fresh.dataset.sig = fresh.className + '|' + fresh.innerHTML;
    const el = old.get(t.infoHash);
    if (!el) return fresh;
    if (el.dataset.sig !== fresh.dataset.sig) {
      el.className = fresh.className;
      el.replaceChildren(...fresh.childNodes);
      el.dataset.sig = fresh.dataset.sig;
      el.setAttribute('aria-label', fresh.getAttribute('aria-label') || '');
    } else {
      // imaginea (păstrată, aceeași pentru poster) a fost mutată în posterul nou: o punem la loc
      const img = fresh.querySelector('img');
      const frame = el.querySelector('.p-frame');
      if (img && frame && !frame.contains(img)) frame.prepend(img);
    }
    el.onclick = fresh.onclick;
    el.oncontextmenu = fresh.oncontextmenu;
    return el;
  });
  // ordinea sau numărul s-au schimbat: abia atunci rearanjăm
  const same = want.length === box.children.length && want.every((el, i) => box.children[i] === el);
  if (!same) box.replaceChildren(...want);
}

function torrentPoster(t) {
  const playing = t.items.find((x) => x.playing);
  const downloading = t.items.find((x) => x.downloading);
  const episodes = t.items.filter((x) => x.kind === 'episode');
  const next = t.items.find((x) => x.index === t.next);
  const movie = t.kind === 'movie' ? t.items[0] : null;
  const b = h('button', 'poster' + (playing ? ' playing' : ''));
  b.type = 'button';
  const frame = h('span', 'p-frame');
  const poster = t.meta && t.meta.poster;
  if (poster) {
    const img = keptImg('poster|' + t.infoHash);
    frame.appendChild(img);
    loadTmdbImg(img, poster);
  } else {
    const ph = h('span', 'p-ph');
    ph.append(icon(t.kind === 'series' ? 'list' : 'magnet'), h('b', null, t.title));
    frame.appendChild(ph);
  }
  // semnul de sus: ce se întâmplă acum
  let badge = null;
  if (playing) badge = h('span', 'badge live', playing.code || tr("Rulează acum"));
  else if (downloading) badge = h('span', 'badge', tr("{}% descărcat", pctOf(downloading.downloaded)));
  else if (t.kind === 'series' && next) badge = h('span', 'badge', next.code);
  else if ((t.kind === 'series' && episodes.length && t.watchedCount >= episodes.length) || (movie && movie.watched)) badge = h('span', 'badge done', tr("Văzut"));
  if (badge) frame.appendChild(badge);
  // bara de jos: descărcarea, altfel cât ai văzut
  const prog = downloading ? downloading.downloaded
    : t.kind === 'series' ? (episodes.length && t.watchedCount < episodes.length ? t.watchedCount / episodes.length : 0)
      : movie && movie.position && !movie.watched && movie.duration ? movie.position / movie.duration : 0;
  if (prog > 0) {
    const bar = h('span', 'progress'); const i = h('i'); i.style.width = Math.min(100, prog * 100) + '%'; bar.appendChild(i); frame.appendChild(bar);
  }
  const sub = h('span', 'p-sub');
  const year = (t.meta && t.meta.year) || (movie && movie.year) || '';
  if (playing) sub.innerHTML = `<b>${esc(tr("Rulează acum"))}</b>`;
  else if (downloading && t.active) sub.textContent = torrentLive(t);
  else if (t.kind === 'series') sub.textContent = [year, tr("{} episoade", episodes.length)].filter(Boolean).join(' · ');
  else sub.textContent = [year, movie && movie.position && !movie.watched ? tr("rămas la {}", fmt(movie.position)) : size(t.length)].filter(Boolean).join(' · ');
  const title = h('span', 'p-title', t.title);
  title.title = t.name || t.title;
  b.append(frame, title, sub);
  b.setAttribute('aria-label', [t.title, sub.textContent, badge && badge.textContent].filter(Boolean).join(', '));
  b.onclick = () => { state.torrentOpen = t.infoHash; state.torSeason = null; renderTorrents(); $('views').scrollTop = 0; };
  b.oncontextmenu = (ev) => {
    ev.preventDefault();
    openMenu({ getBoundingClientRect: () => ({ bottom: ev.clientY, left: ev.clientX }) }, torrentMenu(t));
  };
  return b;
}

function torrentMenu(t) {
  return [
    ...(state.settings.tmdbKey ? [[t.meta ? tr("Nu e filmul ăsta? Alege titlul…") : tr("Caută titlul pe TMDB…"), () => openMatch(t)]] : []),
    [tr("Scoate din listă (filmele rămân pe disc)"), () => api.invoke('torrent:forget', { infoHash: t.infoHash, deleteFiles: false })],
    [tr("Șterge și filmele descărcate"), () => {
      if (confirm(tr("Ștergi „{}” de pe disc? Nu se poate anula.", t.title))) return api.invoke('torrent:forget', { infoHash: t.infoHash, deleteFiles: true });
    }],
  ];
}

// „Nu e filmul ăsta”: variante de la TMDB, alegerea rămâne
let matchFor = null;
function openMatch(t) {
  matchFor = t;
  $('matchFor').textContent = tr("Pentru „{}”", t.name || t.fileTitle || t.title);
  $('matchQuery').value = t.fileTitle || t.title;
  $('matchResults').innerHTML = '';
  $('matchDialog').showModal();
  runMatch();
}
async function runMatch() {
  const t = matchFor;
  const msg = $('matchMsg'), list = $('matchResults');
  msg.textContent = tr("Caut…");
  list.innerHTML = '';
  try {
    const r = await api.invoke('tmdb:search', { infoHash: t.infoHash, query: $('matchQuery').value });
    if (matchFor !== t) return;
    msg.textContent = r.items.length ? (r.kind === 'tv' ? tr("Alege serialul.") : tr("Alege filmul.")) : tr("Nimic găsit. Încearcă alt titlu, fără an sau calitate.");
    for (const it of r.items) {
      const li = h('li');
      const b = h('button', 'match-item' + (t.meta && t.meta.id === it.id ? ' current' : ''));
      b.type = 'button';
      const pv = h('span', 'm-poster');
      if (it.poster) { const img = h('img'); img.alt = ''; pv.appendChild(img); tmdbUrl(it.poster).then((u) => { if (u) setImg(img, u); }); }
      const txt = h('span');
      const head = h('span');
      head.append(h('b', null, it.title), h('span', 'm-year', it.year || ''));
      if (t.meta && t.meta.id === it.id) head.appendChild(h('span', 'tag match', tr("acum")));
      txt.append(head, h('p', null, it.overview || ''));
      b.append(pv, txt);
      b.onclick = async () => {
        b.disabled = true;
        try {
          await api.invoke('tmdb:choose', { infoHash: t.infoHash, id: it.id });
          tmdbUrls.clear();
          $('matchDialog').close();
          refreshTorrents();
        } catch (e) { b.disabled = false; msg.textContent = cleanErr(e); }
      };
      li.appendChild(b);
      list.appendChild(li);
    }
  } catch (e) { msg.textContent = cleanErr(e); }
}
$('matchForm').addEventListener('submit', (e) => { if (e.submitter && e.submitter.value === 'search') { e.preventDefault(); runMatch(); } });

async function torrentDownload(t, it, on) {
  try {
    await api.invoke(on ? 'torrent:download' : 'torrent:stopDownload', { infoHash: t.infoHash, index: it.index });
    if (on) toast(tr("Descarc {}. Îl poți porni oricând.", it.code || it.title || it.name), 'info', 3500);
  } catch (e) { toast(cleanErr(e), 'err'); }
}
// Pregătire înainte de clic: o dată pe fișier, la deschiderea paginii (episodul următor / filmul)
// și când ții mouse-ul peste un episod.
const warmed = new Set();
function prewarm(t, it) {
  if (!t || !it || it.downloaded >= 1 || it.playing) return;
  const key = t.infoHash + '|' + it.index;
  if (warmed.has(key)) return;
  warmed.add(key);
  api.invoke('torrent:prewarm', { infoHash: t.infoHash, index: it.index }).catch(() => {});
}
function renderTorrentDetail(t) {
  $('torTitle').textContent = t.title;
  const m = t.meta;
  const hero = $('torHero');
  hero.classList.toggle('has-art', !!(m && m.image));
  const bd = $('torBackdrop');
  if (m && m.image) {
    // filmul luminează camera, ca pe pagina principală
    if (bd.dataset.want === 'tmdb|' + m.image) { if (bd.classList.contains('ready')) glowFrom(bd); }
    else loadTmdbImg(bd, m.image, null, glowFrom);
  } else { bd.removeAttribute('src'); bd.dataset.want = ''; bd.classList.remove('ready'); }
  const facts = $('torFacts');
  facts.innerHTML = '';
  if (m) {
    const parts = [m.year, (m.genres || []).join(', ')].filter(Boolean).map(esc);
    if (m.rating) parts.push(`<span class="star">★</span> ${esc(m.rating.toLocaleString(locale()))}`);
    facts.innerHTML = parts.join('  ·  ');
  }
  $('torOverview').textContent = (m && m.overview) || '';
  const eps = t.items.filter((x) => x.kind === 'episode');
  $('torSub').textContent = [
    t.kind === 'series' ? tr("{} episoade{} · {} văzute", eps.length, t.seasons.length > 1 ? tr(" în {} sezoane", t.seasons.length) : '', t.watchedCount) : null,
    size(t.length),
  ].filter(Boolean).join(' · ');
  const live = $('torLive');
  const dl = t.items.find((x) => x.downloading);
  live.hidden = !t.active;
  live.textContent = t.active ? [dl ? tr("Se descarcă {}: {}%", dl.code || dl.title || dl.name, pctOf(dl.downloaded)) : tr("Conectat"), torrentLive(t)].join(' · ') : '';
  $('torStop').hidden = !t.active;
  $('torStop').onclick = () => api.invoke('torrent:stop', t.infoHash).catch((e) => toast(cleanErr(e), 'err'));
  $('torMore').onclick = () => openMenu($('torMore'), torrentMenu(t));

  // butonul mare: episodul următor la seriale, filmul la filme
  const target = t.items.find((x) => x.index === t.next) || (t.kind === 'movie' ? t.items[0] : null);
  const tp = $('torPlay');
  tp.hidden = !target || target.playing;
  if (target) {
    const label = target.code || '';
    tp.querySelector('span').textContent = target.position && !target.watched
      ? (label ? tr("Continuă {}", label) : tr("Continuă"))
      : (label ? tr("Pornește {}", label) : tr("Pornește"));
    tp.onclick = () => playTorrent(t, target);
    prewarm(t, target);
  }

  // sezoanele: ale torrentului, plus cele ale aceluiași serial venite în alte torrente
  // (un clic pe unul din ele deschide torrentul lui)
  const seasons = t.seasons;
  const tabs = $('torSeasons');
  if (state.torSeason == null || !seasons.includes(state.torSeason)) {
    const ref = t.items.find((x) => x.playing) || target;
    state.torSeason = (ref && ref.season) || seasons[0] || null;
  }
  const sKey = torrentSeriesKey(t);
  const elsewhere = new Map();
  if (sKey) {
    for (const o of state.torrents || []) {
      if (o.infoHash === t.infoHash || torrentSeriesKey(o) !== sKey) continue;
      for (const n of o.seasons || []) if (n != null && !seasons.includes(n) && !elsewhere.has(n)) elsewhere.set(n, o);
    }
  }
  const allSeasons = [...seasons, ...elsewhere.keys()].sort((a, b) => a - b);
  tabs.innerHTML = '';
  tabs.hidden = allSeasons.length < 2;
  for (const n of allSeasons) {
    const b = h('button', 'seg-btn', tr("Sezonul {}", n));
    b.setAttribute('aria-selected', String(n === state.torSeason));
    const other = elsewhere.get(n);
    b.onclick = other
      ? () => { state.torrentOpen = other.infoHash; state.torSeason = n; renderTorrents(); $('views').scrollTop = 0; }
      : () => { state.torSeason = n; renderTorrentDetail(t); };
    tabs.appendChild(b);
  }
  const shown = seasons.length > 1 ? t.items.filter((x) => x.kind !== 'episode' || x.season === state.torSeason) : t.items;

  const rows = $('torRows');
  const freshRows = [];
  for (const it of shown) {
    const r = h('div', 'ep-row');
    r.setAttribute('role', 'row');
    if (it.downloaded < 1) {
      let hover = null;
      r.addEventListener('mouseenter', () => { hover = setTimeout(() => prewarm(t, it), 400); });
      r.addEventListener('mouseleave', () => clearTimeout(hover));
    }
    if (it.watched) r.classList.add('watched');
    if (t.kind === 'series' && target && target.index === it.index && !it.playing) r.classList.add('next');
    if (it.playing) r.classList.add('playing');
    if (it.downloading) r.classList.add('downloading');
    const th = h('div', 'ep-thumb');
    if (it.still || it.downloaded >= 1) {
      const img = keptImg('ep|' + it.file);
      th.appendChild(img);
      const frame = () => { if (it.downloaded >= 1) loadFrame(img, it.file, null, 320); };
      if (it.still) loadStill(img, it.still, frame); else frame();
    } else {
      const ph = h('span', 't-ph'); ph.appendChild(icon('magnet')); th.appendChild(ph);
    }
    const stc = h('div', 'ep-state');
    const bar = (v) => { const s = h('span', 'bar'); const i = h('i'); i.style.width = `${Math.min(100, v * 100)}%`; s.appendChild(i); return s; };
    if (it.playing) stc.textContent = tr("Rulează acum");
    else if (it.downloading && it.waiting) stc.append(document.createTextNode(tr("Așteaptă · {}%", pctOf(it.downloaded))), bar(it.downloaded));
    else if (it.downloading) stc.append(document.createTextNode(tr("Se descarcă {}%", pctOf(it.downloaded))), bar(it.downloaded));
    else if (it.watched) stc.append(icon('check', 'sm'), document.createTextNode(tr("Văzut")));
    else if (it.position) stc.append(document.createTextNode(tr("Rămas la {}", fmt(it.position))), bar(it.duration ? it.position / it.duration : 0));
    else if (t.kind === 'series' && target && target.index === it.index) stc.textContent = tr("Urmează");
    else if (it.downloaded >= 1) stc.textContent = tr("Descărcat");
    else if (it.downloaded > 0) stc.textContent = tr("{}% descărcat", pctOf(it.downloaded));
    const pb = h('button', 'ep-play');
    pb.setAttribute('aria-label', tr("Pornește {}", it.code || it.title || it.name));
    pb.appendChild(icon('play'));
    rowPlayButton(pb, it.playing, () => playTorrent(t, it));
    // descarcă fără să pornească / oprește descărcarea din fundal
    let dlb = h('span');
    if (!it.playing && it.downloaded < 1) {
      const stopping = it.downloading;
      dlb = h('button', 'ep-dl');
      const label = stopping ? tr("Oprește descărcarea") : it.downloaded > 0 ? tr("Continuă descărcarea") : tr("Descarcă");
      dlb.setAttribute('aria-label', label);
      dlb.title = label;
      dlb.appendChild(icon(stopping ? 'stop' : 'download'));
      dlb.onclick = (ev) => { ev.stopPropagation(); torrentDownload(t, it, !stopping); };
    }
    const name = it.kind === 'episode' ? (it.title || tr("Episodul {}", it.episode)) : (it.title || it.name);
    const nameEl = h('span', 'ep-name', name);
    nameEl.title = it.name;
    const tt = h('div', 'ep-tt');
    const ov = h('span', 'ep-ov', it.overview || '');
    if (it.overview) ov.title = it.overview;
    tt.append(nameEl, ov);
    r.append(th, h('span', 'ep-code', it.code || (it.kind === 'movie' ? tr("Film") : '')), tt, h('span', 'num', size(it.length)), stc, dlb, pb);
    selectableRow(r, it.file, () => playTorrent(t, it));
    r.oncontextmenu = (ev) => {
      ev.preventDefault();
      openMenu({ getBoundingClientRect: () => ({ bottom: ev.clientY, left: ev.clientX }) }, [
        [tr("Pornește"), () => playTorrent(t, it)],
        ...(it.position ? [[tr("De la început"), () => playTorrent(t, it, true)]] : []),
        [it.watched ? tr("Marchează ca nevăzut") : tr("Marchează ca văzut"), () => api.invoke('library:watched', { files: [it.file], watched: !it.watched }).then(refreshTorrents)],
        ...(!it.playing && it.downloaded < 1 ? [[it.downloading ? tr("Oprește descărcarea") : it.downloaded > 0 ? tr("Continuă descărcarea") : tr("Descarcă"), () => torrentDownload(t, it, !it.downloading)]] : []),
        ...(it.downloaded > 0 ? [[tr("Arată în folder"), () => api.invoke('library:reveal', it.file)]] : []),
      ]);
    };
    r.dataset.key = it.file;
    freshRows.push(r);
  }
  keepUnchanged(rows, freshRows);
  $('torName').textContent = t.name && t.name !== t.title ? t.name : '';
}

// Lista vine din nou în fiecare secundă cât se descarcă ceva. Rândurile neschimbate rămân aceleași elemente
// (fără pâlpâit sub mouse și fără să se reîncarce imaginile); doar cele schimbate se înlocuiesc.
function keepUnchanged(box, fresh) {
  const old = new Map([...box.children].map((el) => [el.dataset.key, el]));
  const want = fresh.map((el) => {
    el.dataset.sig = el.className + '|' + el.innerHTML;
    const prev = old.get(el.dataset.key);
    if (!prev || prev.dataset.sig !== el.dataset.sig) return el;
    // imaginea păstrată a fost mutată în rândul nou: o punem la loc în cel vechi
    const img = el.querySelector('img');
    if (img && !prev.contains(img)) { const slot = prev.querySelector('.ep-thumb'); if (slot) slot.prepend(img); }
    return prev;
  });
  const same = want.length === box.children.length && want.every((el, i) => box.children[i] === el);
  if (!same) box.replaceChildren(...want);
}

async function refreshTorrents() {
  state.torrents = await api.invoke('torrent:saved').catch(() => state.torrents);
  if (state.view === 'torrents') renderTorrents();
}
// link magnet din browser sau .torrent deschis cu Trully
api.on('torrent:external', (source) => { if (typeof source === 'string' && source) openTorrentDialog(source); });
api.on('torrents', (list) => { state.torrents = list || []; if (state.view === 'torrents') renderTorrents(); });
api.on('torrent', (st) => { state.torrent = st; renderPlayer(); });
refreshTorrents();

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
  $('phoneIpUrl').textContent = info.ipUrl || '';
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
  pv.querySelectorAll('track').forEach((t) => { try { t.track.mode = 'disabled'; } catch (_) { /* oricum se scoate */ } t.remove(); });
  pvCueList = [];
  pvCueKey = null;
  pvCues.replaceChildren();
  pv.load();
}

// Subtitrările: playerul doar încarcă replicile (mod „hidden”), iar Trully le desenează după timpul filmului. Randarea
// nativă lăsa uneori replica veche pe ecran peste cea nouă (mai ales între replici apropiate, după derulări sau oprirea
// transcodării din mers); așa, ce se vede e mereu ce e activ acum.
const pvCues = $('pvCues');
let pvCueList = [];
let pvCueKey = null;
let pvCueRaf = 0;
function pvCollect() {
  pvCueList = [];
  for (const el of pv.querySelectorAll('track')) {
    const t = el.track;
    if (t && t.mode !== 'disabled' && t.cues) pvCueList.push(...t.cues);
  }
  pvCueList.sort((a, b) => a.startTime - b.startTime);
  pvCueKey = null;
  pvDrawCues();
  pvCueLoop();
}
function pvDrawCues() {
  const t = pv.currentTime || 0;
  const active = [];
  for (const c of pvCueList) {
    if (c.startTime > t) break;
    if (c.endTime > t) active.push(c);
  }
  const key = active.map((c) => c.startTime + '|' + c.text).join('\u0001');
  if (key === pvCueKey) return;
  pvCueKey = key;
  pvCues.replaceChildren(...active.map((c) => { const d = document.createElement('div'); d.className = 'pv-cue'; d.appendChild(c.getCueAsHTML()); return d; }));
  // înălțimea cerută în fișier (setarea „subtitrarea mai sus”): marginea de jos a replicii stă la X% din înălțime
  const first = active[0];
  pvCues.style.bottom = first && typeof first.line === 'number' && first.snapToLines === false ? Math.max(0, 100 - first.line) + '%' : '';
}
function pvCueLoop() {
  if (pvCueRaf || !pvCueList.length) return;
  const step = () => {
    pvCueRaf = 0;
    pvDrawCues();
    if (pvCueList.length && !pv.paused && !pv.ended) pvCueRaf = requestAnimationFrame(step);
  };
  pvCueRaf = requestAnimationFrame(step);
}
for (const ev of ['play', 'playing']) pv.addEventListener(ev, pvCueLoop);
for (const ev of ['pause', 'seeking', 'seeked', 'timeupdate', 'loadedmetadata']) pv.addEventListener(ev, pvDrawCues);
function pvCueSize() {
  const scale = parseFloat(pv.style.getPropertyValue('--cue-scale')) || 1;
  pvCues.style.fontSize = Math.max(14, pv.clientHeight * 0.0575 * scale) + 'px'; // ca „::cue”: 5% din înălțime × 1,15
}
if (window.ResizeObserver) new ResizeObserver(pvCueSize).observe(pv);

function pvTracks(ids) {
  for (const el of pv.querySelectorAll('track')) {
    if (el.track) el.track.mode = ids.includes(+el.dataset.id) ? 'hidden' : 'disabled';
  }
  pvCollect();
}
function pvStyle(style) {
  if (!style) return;
  pv.style.setProperty('--cue-scale', style.fontScale || 1);
  pvCues.style.color = (style.foregroundColor || '').slice(0, 7);
  const bg = /^#000000(?!00)/i.test(style.backgroundColor || '') && !/00$/i.test(style.backgroundColor || '');
  pv.classList.toggle('cue-bg', bg);
  pvCues.classList.toggle('cue-bg', bg);
  pvCueSize();
}
// Ecranul complet e al ferestrei: bara de redare apare peste film când miști mouse-ul.
const exitFullscreen = () => api.invoke('window:fullscreen', false).catch(() => {});
async function toggleFullscreen() { await api.invoke('window:fullscreen').catch(() => {}); }
function fsActivity() {
  if (!document.body.classList.contains('fs')) return;
  document.body.classList.add('fs-ui');
  clearTimeout(fsActivity.t);
  fsActivity.t = setTimeout(function hide() {
    // cât timp mouse-ul e pe bară sau un meniu e deschis, bara rămâne
    if ($('player').matches(':hover') || document.querySelector('.popover:not([hidden])')) { fsActivity.t = setTimeout(hide, 1500); return; }
    document.body.classList.remove('fs-ui');
  }, 2500);
}
api.on('fullscreen', (on) => { document.body.classList.toggle('fs', !!on); if (on) fsActivity(); else document.body.classList.remove('fs-ui'); });
document.addEventListener('mousemove', fsActivity);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('fs')) { e.preventDefault(); exitFullscreen(); }
  else if (document.body.classList.contains('fs')) fsActivity();
});

api.on('local:load', ({ seq, media, opts }) => {
  pvStarting = false;
  pvSeq = seq;
  pvReset();
  $('pvTitle').textContent = displayTitle(state.np && state.np.file, (media.metadata && media.metadata.title) || '');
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
    el.addEventListener('load', () => pvCollect());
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
  // orice reluare a filmului de pe acest calculator (bara, posterul, rândul episodului, telefonul)
  // aduce playerul în față, ca filmul să nu ruleze nevăzut în spatele altei pagini
  if (cmd === 'play') { if (state.view !== 'player') go('player'); pv.play().catch(() => {}); }
  else if (cmd === 'pause') pv.pause();
  else if (cmd === 'seek') pv.currentTime = value;
  else if (cmd === 'tracks') { pvTracks(value.ids || []); pvStyle(value.style); }
  else if (cmd === 'rate') { if (pv.playbackRate !== value) pv.playbackRate = value; }
  else if (cmd === 'volume') { pv.volume = value.level; pv.muted = !!value.muted; }
  else if (cmd === 'stop') {
    pvReset();
    if (state.view === 'player') leavePlayer(); else exitFullscreen();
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
    // pe televizor: după oprire, îl pune și în standby (prin telecomanda Android TV)
    [(state.settings.sleepTvOff ? '✓ ' : '') + tr("Stinge și televizorul"), async () => {
      state.settings = await api.invoke('settings:set', { sleepTvOff: !state.settings.sleepTvOff });
    }],
  ]);
};
$('pvSkipIntro').onclick = (e) => { e.stopPropagation(); api.invoke('intro:skip'); };
// înapoi la pagina de pe care a pornit filmul (torrentul, serialul, biblioteca), la același loc
function leavePlayer() {
  exitFullscreen();
  const back = state.beforePlayer || { view: 'home', scroll: 0 };
  go(back.view || 'home');
  $('views').scrollTop = back.scroll || 0;
}
// „Înapoi” de pe film (butonul din player sau butonul „înapoi” al mouse-ului): filmul de pe acest calculator
// se pune pe pauză, ca să nu ruleze mai departe nevăzut. Îl reiei din bara de jos (clic pe titlu, apoi ▶).
function backFromPlayer() {
  if (state.np && state.np.device === tr("Acest calculator") && !pv.paused) {
    api.invoke('control', { action: 'pause' }).catch(() => {});
    pv.pause();
  }
  leavePlayer();
}
$('pvBack').onclick = backFromPlayer;
window.addEventListener('mouseup', (e) => { if (e.button === 3 && state.view === 'player') { e.preventDefault(); backFromPlayer(); } });
// din bara de jos, înapoi la film când rulează pe calculator
$('npTitle').addEventListener('click', () => { if (state.np && state.np.device === tr("Acest calculator")) go('player'); });
$('npImg').addEventListener('click', () => { if (state.np && state.np.device === tr("Acest calculator")) go('player'); });

// click în afara setărilor: se închid. Un click pe pagină doar le închide, ca să nu pornească din greșeală filmul de sub mouse.
let swallowClick = false;
document.addEventListener('mousedown', (e) => {
  swallowClick = false;
  if (e.button !== 0 || $('settings').hidden || e.target.closest('#settings, #settingsBtn, dialog, .popover, #toast')) return;
  closeSettings();
  swallowClick = !!e.target.closest('#views');
}, true);
document.addEventListener('click', (e) => {
  if (!swallowClick) return;
  swallowClick = false;
  e.preventDefault();
  e.stopPropagation();
}, true);

// click pe fundalul unei ferestre: se închide. Nu și cea de asociere (se scrie un cod de pe televizor) și nici
// una în care ai scris deja ceva într-un formular de conectare.
for (const dlg of document.querySelectorAll('dialog')) {
  if (dlg.id === 'pairDialog') continue;
  let typed = false;
  let downOutside = false;
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  dlg.addEventListener('input', () => { typed = true; });
  dlg.addEventListener('close', () => { typed = false; });
  dlg.addEventListener('mousedown', (e) => { downOutside = outside(e); });
  dlg.addEventListener('click', (e) => {
    if (!downOutside || !outside(e) || (typed && (dlg.id === 'netDialog' || dlg.id === 'srvDialog'))) return;
    dlg.dispatchEvent(new Event('cancel'));
    dlg.close();
  });
}

// taste
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePops(); if (!$('settings').hidden) closeSettings(); return; }
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range') return;
  if (document.querySelector('dialog[open]') || !state.np) return;
  if (e.code === 'Space') { e.preventDefault(); $('playBtn').click(); }
  else if ((e.code === 'KeyG' || e.code === 'KeyH') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); nudgeSubtitle(e.code === 'KeyG' ? -0.1 : 0.1); }
  else if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); $('muteBtn').click(); }
  // săgețile sus / jos doar în player: în rest derulează pagina
  else if ((e.code === 'ArrowUp' || e.code === 'ArrowDown') && state.view === 'player') { e.preventDefault(); keyVolume(e.code === 'ArrowUp' ? 1 : -1); }
  else if (e.code === 'KeyF' && state.view === 'player') { e.preventDefault(); toggleFullscreen(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? -60 : -10 }); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? 60 : 30 }); }
});

function keyVolume(direction) {
  if (!$('volUpBtn').hidden) { stepVolume(direction); return; } // televizor asociat: pașii telecomenzii
  const v = $('vol');
  const step = (Number(v.max) || 1) / 20;
  v.value = String(Math.max(Number(v.min) || 0, Math.min(Number(v.max) || 1, Number(v.value) + direction * step)));
  v.dispatchEvent(new Event('input', { bubbles: true }));
  v.dispatchEvent(new Event('change', { bubbles: true }));
}

// ---------- setări ----------
const AUDIO_HINTS = {
  stereo: "Sunetul filmelor convertite e stereo. Filmele redate direct își păstrează sunetul original.",
  dd: "Dolby Digital merge neschimbat spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital 5.1 înainte de redare.",
  ddp: "Dolby Digital și Dolby Digital Plus (inclusiv Atmos din DD+) merg neschimbate spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital Plus 5.1 înainte de redare. Chromecast nu transmite DTS.",
};
function openSettings() { closePops(); renderSettings(); renderNativeSettings(); renderAbout(); $('settings').hidden = false; }
// Despre: versiunea fiecărei părți (calculator, televizor, telefon, componente)
async function renderAbout() {
  const a = await api.invoke('about:info').catch(() => null);
  if (!a) return;
  $('version').textContent = a.version;
  $('aboutTv').textContent = a.tvApps.length
    ? a.tvApps.map((t) => (t.version ? tr("{}: versiunea {}", t.name, t.version) : tr("{}: nu răspunde acum", t.name))).join('\n')
    : tr("Neasociată");
  $('aboutPhone').textContent = tr("aceeași versiune ({}), vine de la calculator", a.version) + (a.phone.url ? '\n' + a.phone.url : '');
  $('aboutParts').textContent = [a.parts.ffmpeg && 'FFmpeg ' + a.parts.ffmpeg, a.parts.mpv && 'mpv ' + a.parts.mpv.split('-')[0],
    'Electron ' + a.parts.electron].filter(Boolean).join('\n');
}
$('aboutApp').onclick = () => api.invoke('about:open', 'app');
$('aboutTvLink').onclick = () => api.invoke('about:open', 'tv');
function closeSettings() { $('settings').hidden = true; }
$('settingsBtn').onclick = () => ($('settings').hidden ? openSettings() : closeSettings());
$('settingsClose').onclick = closeSettings;
async function saveSetting(patch, restyle) {
  state.settings = await api.invoke('settings:set', patch);
  applyTheme();
  renderSettings();
  renderRemote();
  if (restyle) api.invoke('subtitle:style');
}
// ---------- tema ----------
const THEMES = ['classic', 'neon', 'grid', 'galaxy'];
function applyTheme() {
  const t = THEMES.includes(state.settings && state.settings.theme) ? state.settings.theme : 'classic';
  if (t === 'classic') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try { localStorage.setItem('trully-theme', t); } catch (_) {}
  document.querySelectorAll('#sTheme .theme-card').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === t)));
  // simbolurile ferestrei (–, □, ×) în culoarea textului secundar al temei
  const sym = getComputedStyle(document.documentElement).getPropertyValue('--text-2').trim();
  if (/^#[0-9a-f]{6}$/i.test(sym)) api.invoke('window:symbols', sym).catch(() => {});
}
// ultima temă, aplicată imediat la pornire (fără să clipească întâi tema Clasic)
try { const t = localStorage.getItem('trully-theme'); if (t && t !== 'classic') document.documentElement.dataset.theme = t; } catch (_) {}
document.querySelectorAll('#sTheme .theme-card').forEach((b) => { b.onclick = () => saveSetting({ theme: b.dataset.theme }); });

function renderSettings() {
  applyTheme();
  const s = state.settings;
  $('sLanguage').value = s.language || 'ro';
  $('sAudio').value = s.audioSystem || 'stereo';
  // setarea e a televizorului selectat (soundbarul e la un televizor anume)
  const tv = currentDevice();
  $('sAudioFor').textContent = tv && !tv.local && !tv.native ? tr("Ce ai la „{}”", tv.name) : tr("Ce ai la televizor");
  $('sAudioHint').textContent = tr(AUDIO_HINTS[$('sAudio').value] || '');
  // pe calculator alegerea nu se aplică; în aplicația de pe televizor contează doar pentru volum și Chromecast
  const onPc = !!tv && !!(tv.local || tv.native);
  $('sAudio').disabled = onPc;
  $('sAudioHint').hidden = onPc;
  $('sAudioNote').hidden = !(onPc || (tv && tv.trullyTv));
  $('sAudioNote').textContent = onPc ? tr("Redai pe acest calculator. Alege un televizor din colțul de sus ca să-i setezi sunetul.")
    : tr("Aplicația Trully de pe televizor alege singură cum redă sunetul. Alegerea de aici contează pentru volumul soundbarului și când trimit prin Chromecast.");
  $('sAudioLang').value = s.audioLang || '';
  $('sClarity').value = s.audioClarity || '';
  $('sMaxHeight').value = String(s.maxHeight);
  $('sTvCaps').value = s.tvCaps || 'auto';
  // pe calculator și în aplicația de pe televizor nu se alege: se știe, respectiv raportează aplicația
  const knows = !!tv && !!(tv.local || tv.native || tv.trullyTv);
  $('sTvCaps').disabled = knows;
  api.invoke('tv:caps').then((c) => {
    if (knows) { $('sTvCapsHint').textContent = tv.trullyTv ? tr("Aplicația Trully de pe televizor spune singură ce imagine poate reda.") : tr("Se alege doar pentru un televizor."); return; }
    if (!c) { $('sTvCapsHint').textContent = ''; return; }
    $('sTvCapsHint').textContent = c.hevc
      ? tr("{}: filmele HEVC și HDR merg pe televizor așa cum sunt, în 4K.", c.name)
      : tr("{}: filmele HEVC se convertesc în H.264, iar HDR în SDR (culori corecte, fără HDR).", c.name);
  });
  $('sCopy').checked = s.copyVideo !== false;
  $('sHwDecode').checked = s.hwDecode !== false;
  $('sForce').checked = !!s.forceTranscode;
  $('sSubSize').value = s.subSize; paintRange($('sSubSize'));
  $('sSubSizeVal').textContent = Math.round(s.subSize * 100) + '%';
  $('sSubBg').checked = !!s.subBackground;
  $('sSubColor').value = s.subColor || 'white';
  $('sSubPos').value = s.subPosition || 0; paintRange($('sSubPos'));
  $('sSubPosVal').textContent = subPosLabel(s.subPosition || 0);
  $('osKey').value = s.osApiKey || '';
  $('osLangs').value = s.subLanguages || 'ro,en';
  $('sTorEnc').value = s.torrentEncryption || 'prefer';
  $('sAutoSubs').checked = s.autoSubs !== false;
  if (document.activeElement !== $('tmdbKey')) $('tmdbKey').value = s.tmdbKey || '';
  renderTmdbState();
  $('sTorStealth').checked = s.torrentStealth !== false;
  $('sTorVpn').checked = !!s.torrentVpnOnly;
  $('sTorDown').value = String(s.torrentDownLimit || 0);
  $('sTorUp').value = String(s.torrentUpLimit || 0);
  $('sTorClean').checked = !!s.torrentCleanOnQuit;
  $('sMagnet').checked = s.magnetLinks !== false;
  renderMagnetOwner();
  $('sTray').checked = s.keepInTray !== false;
  $('sLogin').checked = !!s.openAtLogin;
  api.invoke('torrent:folder').then(renderTorDir).catch(() => {});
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
// sunet direct: ieșirile audio și ecranele, cerute când se deschid setările
async function renderNativeSettings() {
  const o = await api.invoke('native:options').catch(() => null);
  $('sNative').hidden = !o;
  if (!o) return;
  const sa = $('sNativeAudio');
  sa.innerHTML = '';
  const autoName = o.auto && (o.devices.find((d) => d.name === o.auto) || {}).description;
  sa.appendChild(new Option(autoName ? tr("Automat ({})", autoName) : tr("Automat (ieșirea implicită din Windows)"), ''));
  for (const d of o.devices) sa.appendChild(new Option(d.description, d.name));
  sa.value = state.settings.nativeAudioDevice || '';
  const ss = $('sNativeScreen');
  ss.innerHTML = '';
  ss.appendChild(new Option(o.screens.length > 1 ? tr("Automat (ecranul secundar cel mai mare)") : tr("Automat"), ''));
  for (const s of o.screens) ss.appendChild(new Option(s.label, s.id));
  ss.value = state.settings.nativeScreen || '';
}
$('sNativeAudio').onchange = () => saveSetting({ nativeAudioDevice: $('sNativeAudio').value });
$('sNativeScreen').onchange = () => saveSetting({ nativeScreen: $('sNativeScreen').value });
$('sTorEnc').onchange =() => saveSetting({ torrentEncryption: $('sTorEnc').value });
$('sTorStealth').onchange = () => saveSetting({ torrentStealth: $('sTorStealth').checked });
$('sTorVpn').onchange = () => saveSetting({ torrentVpnOnly: $('sTorVpn').checked });
$('sTorDown').onchange = () => saveSetting({ torrentDownLimit: +$('sTorDown').value });
$('sTorUp').onchange = () => saveSetting({ torrentUpLimit: +$('sTorUp').value });
$('sTorClean').onchange = () => saveSetting({ torrentCleanOnQuit: $('sTorClean').checked });
$('sMagnet').onchange = () => saveSetting({ magnetLinks: $('sMagnet').checked });
$('sTray').onchange = () => saveSetting({ keepInTray: $('sTray').checked });
$('sLogin').onchange = () => saveSetting({ openAtLogin: $('sLogin').checked });
function renderTorDir(f) {
  if (!f) return;
  $('sTorDir').textContent = f.path;
  $('sTorDirReset').hidden = !f.custom;
}
$('sTorDirOpen').onclick = () => api.invoke('torrent:folderOpen');
$('sTorDirPick').onclick = () => api.invoke('torrent:folderPick').then(renderTorDir).catch((e) => toast(cleanErr(e), 'err'));
$('sTorDirReset').onclick = () => api.invoke('torrent:folderReset').then(renderTorDir).catch((e) => toast(cleanErr(e), 'err'));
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
$('sAudioLang').onchange = () => saveSetting({ audioLang: $('sAudioLang').value });
$('sClarity').onchange = () => saveSetting({ audioClarity: $('sClarity').value });
$('sMaxHeight').onchange = () => saveSetting({ maxHeight: +$('sMaxHeight').value });
$('sTvCaps').onchange = () => saveSetting({ tvCaps: $('sTvCaps').value });
$('sCopy').onchange = () => saveSetting({ copyVideo: $('sCopy').checked });
$('sHwDecode').onchange = () => saveSetting({ hwDecode: $('sHwDecode').checked });
$('sForce').onchange = () => saveSetting({ forceTranscode: $('sForce').checked });
$('sSubSize').oninput = () => { paintRange($('sSubSize')); $('sSubSizeVal').textContent = Math.round($('sSubSize').value * 100) + '%'; };
$('sSubSize').onchange = () => saveSetting({ subSize: +$('sSubSize').value }, true);
$('sSubBg').onchange = () => saveSetting({ subBackground: $('sSubBg').checked }, true);
$('sSubColor').onchange = () => saveSetting({ subColor: $('sSubColor').value }, true);
function subPosLabel(v) { return +v ? tr("+{}%", Math.round(v * 100)) : tr("jos"); }
$('sSubPos').oninput = () => { paintRange($('sSubPos')); $('sSubPosVal').textContent = subPosLabel($('sSubPos').value); };
$('sSubPos').onchange = () => saveSetting({ subPosition: +$('sSubPos').value }, true);
$('osKey').onchange = () => saveSetting({ osApiKey: $('osKey').value.trim() });
$('osLangs').onchange = () => saveSetting({ subLanguages: $('osLangs').value.trim() || 'ro,en' });
async function renderOs() {
  const st = await api.invoke('os:status');
  $('osKeyHint').hidden = $('osKeyField').hidden = !!st.builtinKey;
  $('osLoggedOut').hidden = !!st.user;
  $('osLoggedIn').hidden = !st.user;
  $('osWho').textContent = st.user ? tr("Conectat ca {}", st.user) + (st.remaining != null ? tr(" · {} descărcări rămase", st.remaining) : '') : '';
}
$('osLogin').onclick = async () => {
  const fail = (text) => { $('osError').textContent = text; $('osError').hidden = false; };
  $('osError').hidden = true;
  const username = $('osUser').value.trim();
  if (username.includes('@')) return fail(tr("Scrie numele de utilizator din profil, nu adresa de e-mail."));
  $('osLogin').disabled = true;
  try { await api.invoke('os:login', { username, password: $('osPass').value }); $('osPass').value = ''; renderOs(); }
  catch (e) { fail(cleanErr(e)); }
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
api.on('mirrors', (m) => { state.mirrors = m; renderDevices(); });
$('mirrorSync').onclick = async () => {
  try { state.mirrors = await api.invoke('mirror:sync'); renderDevices(); toast(tr("Am adus dispozitivele la același punct."), 'info', 2500); }
  catch (e) { toast(cleanErr(e), 'err'); }
};
api.on('library', (l) => { state.library = l; if (state.view === 'torrents') refreshTorrents(); else render(); });
// „Episodul următor” de la începutul genericului, cu numărătoare (o ține Trully, pentru toate ecranele)
function renderNextPrompt() {
  const p = state.nextPrompt;
  $('nextEp').hidden = !p;
  $('pvNext').hidden = !p;
  if (!p) return;
  const text = tr("{} · {} s", p.label, p.seconds);
  for (const b of [$('nextEpBtn'), $('pvNextBtn')]) {
    b.querySelector('span').textContent = text;
    b.style.setProperty('--p', `${Math.round((1 - p.seconds / 10) * 100)}%`);
  }
}
// „Acest calculator · sunet direct” folosește mpv, care se descarcă doar la prima folosire, cu acordul tău
let mpvAsking = false;
async function askInstallMpv() {
  if (mpvAsking) return;
  mpvAsking = true;
  try {
    const info = await api.invoke('mpv:info');
    if (info.installed) return;
    const mb = Math.round(info.size / 1e6);
    if (!confirm(tr("Pentru sunet direct spre receiver, Trully folosește playerul mpv (licență GPL). Îl descarc acum de pe github.com/shinchiro/mpv-winbuild-cmake ({} MB) și îl verific înainte de folosire?", mb))) return;
    toast(tr("Descarc mpv…"), 'info', 3000);
    await api.invoke('mpv:install');
    toast(tr("mpv e gata. Poți folosi sunetul direct."), 'info', 4000);
  } catch (e) {
    toast(tr("Nu am putut descărca mpv: {}", cleanErr(e)), 'err');
  } finally { mpvAsking = false; }
}
api.on('mpv:needed', () => askInstallMpv());
let mpvToastAt = 0;
api.on('mpv:progress', (p) => {
  if (p < 1 && Date.now() - mpvToastAt > 1500) { mpvToastAt = Date.now(); toast(tr("Descarc mpv… {}%", Math.round(p * 100)), 'info', 2000); }
});

api.on('nextPrompt', (p) => { state.nextPrompt = p; renderNextPrompt(); });
for (const id of ['nextEpBtn', 'pvNextBtn']) $(id).onclick = (e) => { e.stopPropagation(); api.invoke('next:now'); };
for (const id of ['nextEpCancel', 'pvNextCancel']) $(id).onclick = (e) => { e.stopPropagation(); api.invoke('next:cancel'); };

api.on('nowPlaying', (np) => { state.np = np; renderPlayer(); renderSleep(); renderDevices(); if (!$('avPop').hidden) renderAv(); if (state.view === 'torrents') refreshTorrents(); else render(); });
api.on('status', (st) => {
  const prev = state.status.state;
  if (state.view === 'player' && !$('pvWait').hidden) {
    if (st.state === 'LOADING' && st.message) $('pvWaitText').textContent = st.message;
    // n-a pornit nimic: înapoi de unde ai pornit, eroarea apare jos
    if (st.state === 'ERROR' && pv.readyState === 0) { $('pvWait').hidden = true; leavePlayer(); }
  }
  if (pvStarting && (st.state === 'ERROR' || st.state === 'IDLE')) abandonStart();
  state.status = { ...state.status, message: undefined, canStartStereo: false, ...st };
  if (st.state === 'ERROR' || st.state === 'DISCONNECTED') { if (st.message) toast(st.message, 'err'); }
  if (st.state === 'IDLE' && !state.np) state.status = { state: 'IDLE' };
  renderPlayer();
  syncRowPlayButtons();
  if (prev !== state.status.state) renderDevices();
  if (state.view === 'home' && (state.np || st.state === 'LOADING' || prev === 'LOADING')) renderHero();
});
api.on('volume', renderVolume);
api.on('dolbyProgress', (message) => { state.dolbyProgress = message; renderPlayer(); });
function renderEncoder(e) {
  $('sEncoder').textContent = ({ h264_nvenc: tr("NVIDIA NVENC (placa video)"), h264_qsv: tr("Intel Quick Sync (placa video)"), h264_amf: tr("AMD AMF (placa video)"), h264_videotoolbox: tr("Apple VideoToolbox (cipul Mac-ului)"), libx264: tr("x264 (procesor)") })[e] || e;
}
api.on('encoder', renderEncoder);
api.on('log', (line) => { const el = $('log'); el.textContent = (el.textContent + new Date().toLocaleTimeString(locale()) + '  ' + line + '\n').slice(-20000); });
api.on('toast', (msg) => toast(msg, 'info', 7000));
api.on('settings', (s) => { if (s) { state.settings = s; applyTheme(); renderDevices(); renderHome(); } });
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
    library: init.library, dolbyProgress: init.dolbyProgress, remotePaired: init.remotePaired || [], mirrors: init.mirrors || [] });
  applyTheme();
  renderRemote();
  if (init.status) state.status = init.status;
  $('version').textContent = init.version;
  if (init.encoder) renderEncoder(init.encoder);
  renderDevices(); renderPlayer(); render();
  paintRange(vol);
  if (sessionStorage.getItem('reopenSettings')) {
    sessionStorage.removeItem('reopenSettings');
    openSettings();
    $('sLanguage').focus();
  }
})();

// ---------- folder din rețea (NAS) ----------
function netChip(label, iconName, onClick) {
  const b = h('button', 'chip net-chip');
  b.type = 'button';
  if (iconName) b.appendChild(icon(iconName));
  b.appendChild(document.createTextNode(label));
  b.onclick = onClick;
  return b;
}
async function netShowShares(host) {
  const box = $('netShares');
  box.hidden = false;
  box.innerHTML = '';
  box.appendChild(h('span', 'muted small', tr("Caut folderele de pe {}…", host)));
  $('netErr').textContent = '';
  try {
    const r = await api.invoke('net:shares', { host, user: $('netUser').value.trim(), pass: $('netPass').value });
    box.innerHTML = '';
    if (!r.shares.length) { box.appendChild(h('span', 'muted small', tr("Scrie numele folderului după {}.", '\\\\' + host + '\\'))); return; }
    for (const sh of r.shares) {
      box.appendChild(netChip(sh, 'folder', () => {
        $('netPath').value = '\\\\' + host + '\\' + sh;
        box.querySelectorAll('.net-chip').forEach((c) => c.classList.toggle('on', c.textContent === sh));
      }));
    }
  } catch (e) {
    box.innerHTML = '';
    $('netErr').textContent = cleanErr(e);
    if (/refuzat|denied|parol/i.test($('netErr').textContent)) { $('netLogin').open = true; $('netUser').focus(); }
  }
}
async function openNetDialog() {
  $('netErr').textContent = '';
  $('netShares').hidden = true;
  $('netFound').innerHTML = '';
  $('netFoundLabel').textContent = tr("Caut în rețea…");
  $('netDialog').showModal();
  $('netPath').focus();
  const found = await api.invoke('net:discover').catch(() => []);
  $('netFoundLabel').textContent = found.length ? tr("Găsite în rețea") : tr("Nu am găsit singur niciun NAS. Scrie adresa lui mai jos.");
  for (const d of found) {
    $('netFound').appendChild(netChip(d.name, 'nas', () => {
      $('netFound').querySelectorAll('.net-chip').forEach((c) => c.classList.toggle('on', c.textContent === d.name));
      $('netPath').value = '\\\\' + d.host + '\\';
      netShowShares(d.host);
    }));
  }
}
$('netAddBtn').onclick = openNetDialog;
['netPath', 'netUser', 'netPass'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('netOk').click(); } }));
$('netForm').addEventListener('submit', async (e) => {
  if (!e.submitter || e.submitter.value !== 'add') return;
  e.preventDefault();
  const ok = $('netOk');
  ok.disabled = true;
  ok.textContent = tr("Verific…");
  $('netErr').textContent = '';
  try {
    const r = await api.invoke('net:add', { folder: $('netPath').value, user: $('netUser').value.trim(), pass: $('netPass').value });
    $('netPass').value = '';
    $('netDialog').close();
    toast(r.added ? tr("Am adăugat {}. Caut filmele în fundal.", r.folder) : tr("Era deja în bibliotecă."), 'info', 4000);
  } catch (err) {
    $('netErr').textContent = cleanErr(err);
    if (/refuzat|denied|parol/i.test($('netErr').textContent)) { $('netLogin').open = true; $('netUser').focus(); }
  } finally {
    ok.disabled = false;
    ok.textContent = tr("Adaugă");
  }
});

// ---------- Jellyfin / Plex ----------
let srvKind = 'jellyfin';
let plexPoll = null;
function setSrvKind(kind) {
  srvKind = kind;
  document.querySelectorAll('[data-srv]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.srv === kind)));
  $('srvJellyfin').hidden = kind !== 'jellyfin';
  $('srvPlex').hidden = kind !== 'plex';
  $('srvOk').textContent = kind === 'plex' ? tr("Conectează cu Plex") : tr("Conectează");
  $('srvErr').textContent = '';
}
document.querySelectorAll('[data-srv]').forEach((b) => { b.onclick = () => setSrvKind(b.dataset.srv); });
async function openSrvDialog() {
  clearInterval(plexPoll);
  $('srvErr').textContent = '';
  $('srvPlexMsg').textContent = '';
  $('srvFound').innerHTML = '';
  $('srvFoundLabel').textContent = tr("Caut în rețea…");
  setSrvKind(srvKind);
  $('srvDialog').showModal();
  const found = await api.invoke('srv:discover').catch(() => []);
  const jelly = found.filter((f) => f.kind === 'jellyfin');
  const plex = found.filter((f) => f.kind === 'plex');
  $('srvFoundLabel').textContent = jelly.length ? tr("Găsite în rețea") : tr("Nu am găsit singur niciun server Jellyfin. Scrie adresa lui mai jos.");
  for (const d of jelly) {
    $('srvFound').appendChild(netChip(d.name, 'media', () => {
      $('srvFound').querySelectorAll('.net-chip').forEach((c) => c.classList.toggle('on', c.textContent === d.name));
      $('srvUrl').value = d.url;
      $('srvUser').focus();
    }));
  }
  if (!jelly.length && plex.length && srvKind === 'jellyfin') setSrvKind('plex');
  if (plex.length) $('srvPlexMsg').textContent = tr("Am găsit în rețea: {}.", plex.map((p) => p.name).join(', '));
}
$('srvAddBtn').onclick = openSrvDialog;
$('srvDialog').addEventListener('close', () => clearInterval(plexPoll));
['srvUrl', 'srvUser', 'srvPass'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('srvOk').click(); } }));
$('srvForm').addEventListener('submit', async (e) => {
  if (!e.submitter || e.submitter.value !== 'go') return;
  e.preventDefault();
  const ok = $('srvOk');
  $('srvErr').textContent = '';
  if (srvKind === 'plex') {
    ok.disabled = true;
    try {
      const id = await api.invoke('srv:plexStart');
      $('srvPlexMsg').textContent = tr("Confirmă în browser, apoi revino aici. Aștept…");
      const started = Date.now();
      clearInterval(plexPoll);
      plexPoll = setInterval(async () => {
        if (Date.now() - started > 5 * 60 * 1000) { clearInterval(plexPoll); ok.disabled = false; $('srvPlexMsg').textContent = ''; $('srvErr').textContent = tr("Nu a venit confirmarea de la Plex. Încearcă din nou."); return; }
        const r = await api.invoke('srv:plexCheck', id).catch(() => ({ pending: true }));
        if (r.pending) return;
        clearInterval(plexPoll);
        ok.disabled = false;
        if (!r.added.length) {
          $('srvPlexMsg').textContent = '';
          $('srvErr').textContent = r.unreachable.length ? tr("Nu pot ajunge la {} din rețeaua asta.", r.unreachable.join(', ')) : tr("Contul Plex nu are niciun server.");
          return;
        }
        $('srvDialog').close();
        toast(tr("Am adăugat {}.", r.added.map((s) => s.name + ' (' + tr("{} titluri", s.count) + ')').join(', ')), 'info', 5000);
      }, 2000);
    } catch (err) { ok.disabled = false; $('srvErr').textContent = cleanErr(err); }
    return;
  }
  ok.disabled = true;
  ok.textContent = tr("Mă conectez…");
  try {
    const r = await api.invoke('srv:jellyfin', { url: $('srvUrl').value, user: $('srvUser').value.trim(), pass: $('srvPass').value });
    $('srvPass').value = '';
    $('srvDialog').close();
    toast(tr("Am adăugat {} ({} titluri).", r.name, r.count), 'info', 5000);
  } catch (err) {
    $('srvErr').textContent = cleanErr(err);
  } finally {
    ok.disabled = false;
    ok.textContent = tr("Conectează");
  }
});

// cine deschide linkurile magnet acum (Windows poate ține minte altă aplicație, de exemplu qBittorrent)
// Mac: altă formulare pentru linkurile magnet (nu există Setările Windows)
const isMac = /Mac/.test(navigator.platform);
async function renderMagnetOwner() {
  const box = $('sMagnetOwner');
  if (state.settings.magnetLinks === false) { box.hidden = true; return; }
  const o = await api.invoke('magnet:status').catch(() => null);
  box.hidden = !o || o.trully;
  if (o && !o.trully) $('sMagnetOwnerText').textContent = o.translocated
    ? tr("macOS rulează Trully dintr-o copie temporară, așa că linkurile magnet nu ajung aici. Mută Trully în Applications și deschide-l de acolo.")
    : isMac ? tr("Acum Mac-ul deschide linkurile magnet cu {}. Apasă butonul ca să le deschidă Trully.", o.name)
      : tr("Acum Windows deschide linkurile magnet cu {}. Alege Trully din Setările Windows, la „magnet”.", o.name);
  $('sMagnetChoose').hidden = !!(o && o.translocated);
}
$('sMagnetChoose').onclick = async () => {
  const r = await api.invoke('magnet:choose').catch(() => null);
  if (isMac) { toast(r && r.ok ? tr("Gata: linkurile magnet se deschid acum cu Trully.") : tr("macOS nu a acceptat schimbarea. Mută Trully în Applications și încearcă din nou."), r && r.ok ? 'info' : 'err', 6000); renderMagnetOwner(); return; }
  toast(tr("În Setările Windows, la „magnet”, alege Trully."), 'info', 6000);
};
window.addEventListener('focus', () => { if (!$('settings').hidden) renderMagnetOwner(); });
