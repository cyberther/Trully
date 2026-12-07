// Telecomanda pe telefon: primește starea de la Trully pe o conexiune deschisă (o dată la schimbare) și trimite comenzi.
// Adresa paginii conține codul secret; cererile merg relativ la ea. Dacă Trully nu mai răspunde la adresa asta
// (calculatorul a primit alt IP), telecomanda îl caută în rețea pe aceeași cale secretă și continuă de acolo.
(() => {
  const $ = (id) => document.getElementById(id);
  const path = location.pathname.replace(/\/$/, '');
  let base = path; // cu altă adresă: 'http://IP:port' + path
  let st = null;
  let seeking = false;
  let artKey = '';
  // cât degetul e pe ecran nu refacem listele: altfel butonul atins dispare înainte de click
  let touching = false;
  let touchTimer = null;
  document.addEventListener('pointerdown', () => { clearTimeout(touchTimer); touching = true; }, true);
  const release = () => { clearTimeout(touchTimer); touchTimer = setTimeout(() => { touching = false; }, 400); };
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);
  let contKey = '';
  // căutare fără diacritice: „sotia” găsește „Soția”
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  };
  const paint = (r) => r.style.setProperty('--pct', ((r.value / (r.max || 1)) * 100) + '%');

  // „Episodul următor”: Trully trimite timpul rămas cam o dată pe secundă, neregulat; între actualizări numărăm
  // aici, cadru cu cadru, ca bara să se umple lin (aceeași socoteală ca src/renderer/countdown.js)
  let nextShown = null;
  let nextRaf = 0;
  function countdownAt(p, elapsedMs) {
    const total = p.total || 10;
    const start = p.remaining != null ? p.remaining : p.seconds;
    const left = Math.max(0, start - (p.running ? elapsedMs / 1000 : 0));
    return { seconds: Math.max(1, Math.ceil(left - 1e-9)), fraction: Math.min(1, Math.max(0, 1 - left / total)) };
  }
  function drawNext() {
    nextRaf = 0;
    if (!nextShown) return;
    const c = countdownAt(nextShown.p, performance.now() - nextShown.at);
    const text = `${nextShown.p.label} · ${c.seconds} s`;
    const b = $('nextNow');
    if (b.textContent !== text) b.textContent = text;
    b.style.setProperty('--f', c.fraction.toFixed(4));
    if (nextShown.p.running && c.fraction < 1 && !document.hidden) nextRaf = requestAnimationFrame(drawNext);
  }

  // Fiecare apăsare pleacă imediat (nu mai așteaptă după cea dinainte); vibrația confirmă atingerea pe loc.
  async function cmd(action, value) {
    if (navigator.vibrate) navigator.vibrate(12);
    try {
      const r = await fetch(base + '/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, value }) });
      if (r.ok) render(await r.json());
    } catch (_) { /* conexiunea se reface singură */ }
  }

  function render(s) {
    st = s;
    $('err').hidden = true;
    if (s.lan) remember(s.lan);
    document.documentElement.lang = s.lang || 'ro';
    if (s.theme && s.theme !== 'classic') document.documentElement.dataset.theme = s.theme;
    else delete document.documentElement.dataset.theme;
    $('deviceName').textContent = s.device || '';
    if (s.version) $('about').textContent = `Trully ${s.version} · ${location.host}`;
    renderDevices(s);
    const np = s.now;
    $('now').hidden = !np;
    $('idle').hidden = !!np;
    if (np) {
      $('title').textContent = np.title;
      $('sub').textContent = np.subtitle || '';
      $('state').textContent = np.message || np.stateLabel || '';
      if (!seeking) {
        $('seek').max = Math.floor(np.duration || 0);
        $('seek').value = Math.floor(np.position || 0);
        paint($('seek'));
        $('pos').textContent = fmt(np.position);
      }
      $('dur').textContent = fmt(np.duration);
      $('play').textContent = np.playing ? '❚❚' : '▶';
      $('prev').disabled = !np.hasPrev;
      $('next').disabled = !np.hasNext;
      $('mute').classList.toggle('on', !!np.muted);
      $('intro').hidden = !np.intro;
      if (np.intro) $('intro').textContent = np.intro.label;
      // „Episodul următor”, de la începutul genericului, cu numărătoarea ținută de Trully
      $('nextRow').hidden = !np.next;
      nextShown = np.next ? { p: np.next, at: performance.now() } : null;
      if (np.next) $('nextCancel').textContent = np.next.cancel;
      cancelAnimationFrame(nextRaf); // o singură buclă de desenare
      drawNext();
      const key = np.file; // cadru fix, nu se schimbă cât rulează
      if (key !== artKey) { artKey = key; $('art').src = base + '/art?k=' + encodeURIComponent(key); }
      const sel = $('subs');
      const opts = (np.subtitles || []).map((o) => o.id + '|' + o.label).join('\n');
      if (sel.dataset.opts !== opts) {
        sel.dataset.opts = opts;
        sel.innerHTML = '';
        for (const o of np.subtitles || []) {
          const e = document.createElement('option');
          e.value = o.id; e.textContent = o.label;
          sel.appendChild(e);
        }
      }
      if (document.activeElement !== sel) sel.value = np.subtitleId || 'none';
      $('sleepTvWrap').hidden = !np.canTvOff;
      if (document.activeElement !== $('sleepTv')) $('sleepTv').checked = !!np.sleepTvOff;
      const sl = np.sleep;
      if (document.activeElement !== $('sleep')) $('sleep').value = sl ? String(sl.mode) : '';
      if (sl && sl.endsAt) $('state').textContent += ` · ☾ ${Math.max(1, Math.ceil((sl.endsAt - Date.now()) / 60000))} min`;
      else if (sl) $('state').textContent += ' · ☾';
    }
    const list = $('contList');
    $('cont').hidden = !(s.continue && s.continue.length);
    const key = JSON.stringify(s.continue || []);
    if (key === contKey || touching) return;
    contKey = key;
    list.innerHTML = '';
    for (const c of s.continue || []) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      const t = document.createElement('b'); t.textContent = c.title;
      const sm = document.createElement('small'); sm.textContent = c.detail;
      b.append(t, sm);
      b.onclick = () => cmd('playFile', c.file);
      li.appendChild(b);
      list.appendChild(li);
    }
  }

  // ---------- Pe ce televizor ----------
  let devKey = '';
  function renderDevices(s) {
    const list = s.devices || [];
    $('device').hidden = !list.length;
    const key = JSON.stringify([list, s.deviceId]);
    if (key === devKey || touching) return;
    devKey = key;
    const ul = $('devList');
    ul.innerHTML = '';
    for (const d of list) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(d.id === s.deviceId));
      const txt = document.createElement('span'); txt.className = 'txt';
      const n = document.createElement('b'); n.textContent = d.name;
      const k = document.createElement('small'); k.textContent = d.kind || '';
      txt.append(n, k);
      const ok = document.createElement('span'); ok.className = 'ok'; ok.textContent = d.id === s.deviceId ? '✓' : '';
      b.append(txt, ok);
      b.onclick = () => { showDevices(false); if (d.id !== s.deviceId) cmd('device', d.id); };
      li.appendChild(b);
      ul.appendChild(li);
    }
  }
  function showDevices(open) {
    $('devPanel').hidden = !open;
    $('device').setAttribute('aria-expanded', String(open));
  }
  $('device').onclick = () => showDevices($('devPanel').hidden);

  // ---------- legătura cu Trully ----------
  // adresele unde a fost găsit (IP:port), cele mai noi întâi
  const known = () => { try { return JSON.parse(localStorage.getItem('trully-hosts') || '[]'); } catch (_) { return []; } };
  function remember(host) {
    const list = known();
    if (list[0] === host) return;
    try { localStorage.setItem('trully-hosts', JSON.stringify([host, ...list.filter((h) => h !== host)].slice(0, 6))); } catch (_) {}
  }
  const originOf = (host) => 'http://' + host;
  async function answers(origin) {
    try {
      const r = await fetch((origin === location.origin ? '' : origin) + path + '/state', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
      return r.ok;
    } catch (_) { return false; }
  }
  // Unde e Trully acum: adresa paginii, adresele știute, trully.local, apoi toată rețeaua (același port, aceeași cale).
  let searching = null;
  function findTrully() {
    if (searching) return searching;
    searching = (async () => {
      const hosts = known();
      const port = (hosts[0] || '').split(':')[1] || location.port || '47821';
      const first = [location.origin, ...hosts.map(originOf), 'http://trully.local:' + port];
      for (const o of [...new Set(first)]) if (await answers(o)) return o;
      const ip = (hosts[0] || location.hostname).split(':')[0];
      const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec(ip);
      if (!m) return null;
      const all = Array.from({ length: 254 }, (_, i) => `http://${m[1]}.${i + 1}:${port}`);
      let found = null;
      let next = 0;
      const worker = async () => { while (!found && next < all.length) { const o = all[next++]; if (await answers(o)) found = found || o; } };
      await Promise.all(Array.from({ length: 24 }, worker));
      return found;
    })().finally(() => { searching = null; });
    return searching;
  }

  let es = null;
  let failures = 0;
  async function connect() {
    if (es) { es.close(); es = null; }
    if (!window.EventSource) return poll();
    es = new EventSource(base + '/events');
    es.onmessage = (e) => { failures = 0; try { render(JSON.parse(e.data)); } catch (_) {} };
    es.onerror = async () => {
      es.close(); es = null;
      failures++;
      if (failures >= 2) $('err').hidden = false;
      // după a doua încercare eșuată, poate s-a schimbat adresa: o căutăm
      if (failures >= 2) {
        const o = await findTrully();
        if (o) base = (o === location.origin ? '' : o) + path;
      }
      setTimeout(connect, Math.min(5000, 400 * failures));
    };
  }
  // telefoanele vechi, fără EventSource: o întrebare pe secundă, ca înainte.
  // O singură buclă: un apel în plus (ecranul aprins) doar o grăbește, nu pornește încă una.
  let pollTimer = null;
  let polling = false;
  async function poll() {
    clearTimeout(pollTimer);
    if (polling) return;
    polling = true;
    try {
      const r = await fetch(base + '/state', { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      render(await r.json());
    } catch (_) {
      $('err').hidden = false;
      const o = await findTrully();
      if (o) base = (o === location.origin ? '' : o) + path;
    } finally {
      polling = false;
    }
    pollTimer = setTimeout(poll, document.hidden ? 5000 : 1000);
  }
  // ecranul telefonului s-a aprins din nou: legătura poate fi moartă, o refacem imediat;
  // pe fila Torrente progresul se oprise cât ecranul era stins
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (!window.EventSource) poll();
    else if (!es) connect();
    if (!$('torView').hidden) loadTorrents();
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  document.querySelectorAll('[data-cmd]').forEach((b) => {
    b.onclick = () => {
      const c = b.dataset.cmd;
      if (c === 'back') cmd('skip', -10);
      else if (c === 'fwd') cmd('skip', 30);
      else if (c === 'voldown') cmd('volumeStep', -1);
      else if (c === 'volup') cmd('volumeStep', 1);
      else if (c === 'mute') cmd('mute', !(st && st.now && st.now.muted));
      else cmd(c);
    };
  });
  $('play').onclick = () => cmd(st && st.now && st.now.playing ? 'pause' : 'play');
  $('intro').onclick = () => cmd('skipIntro');
  $('nextNow').onclick = () => cmd('nextNow');
  $('nextCancel').onclick = () => cmd('nextCancel');
  $('subs').onchange = (e) => cmd('subtitle', e.target.value);
  $('sleep').onchange = (e) => cmd('sleep', e.target.value || null);
  $('sleepTv').onchange = (e) => cmd('sleepTvOff', e.target.checked);
  $('seek').oninput = () => { seeking = true; $('pos').textContent = fmt($('seek').value); paint($('seek')); };
  $('seek').onchange = async () => { await cmd('seek', +$('seek').value); setTimeout(() => { seeking = false; }, 1500); };

  // ---------- Bibliotecă ----------
  let lib = null;
  let kind = 'series';
  let kindChosen = false;
  let openSeries = null;
  const T = (id) => (document.getElementById(id).dataset.t || '');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const pct = (p) => Math.round((p || 0) * 100) + '%';

  function showTab(tab) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $('nowView').hidden = tab !== 'now';
    $('libView').hidden = tab !== 'lib';
    $('torView').hidden = tab !== 'tor';
    window.scrollTo(0, 0);
    if (tab === 'lib') loadLibrary();
    if (tab === 'tor') loadTorrents();
  }
  document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });

  async function loadLibrary() {
    try {
      const r = await fetch(base + '/library', { cache: 'no-store' });
      if (r.ok) lib = await r.json();
    } catch (_) { /* rămâne lista veche */ }
    renderLibrary();
  }

  function thumb(image, letter) {
    const t = el('span', 'thumb', image ? '' : (letter || '').slice(0, 1).toUpperCase());
    if (image) t.style.backgroundImage = `url("${base}/img-${image}.jpg")`;
    return t;
  }

  function renderLibrary() {
    if (!lib) return;
    if (openSeries) { renderSeries(); return; }
    $('libTop').hidden = false;
    $('seriesView').hidden = true;
    // fără seriale, dar cu filme: pornim direct pe Filme
    if (!kindChosen && kind === 'series' && !lib.series.length && lib.movies.length) {
      kind = 'movies';
      document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x.dataset.kind === kind));
    }
    const q = norm($('libSearch').value.trim());
    const list = $('libList');
    list.innerHTML = '';
    const items = (kind === 'series' ? lib.series : lib.movies).filter((x) => !q || norm(x.title).includes(q));
    $('libNone').hidden = items.length > 0;
    for (const x of items) {
      const li = el('li');
      const b = el('button', 'lib-item' + (x.playing || (x.next && x.next.playing) ? ' playing' : ''));
      const txt = el('span', 'txt');
      txt.append(el('b', null, x.title));
      if (kind === 'series') {
        const n = x.next;
        txt.append(el('small', null, n ? `${n.code}${n.title ? ' · ' + n.title : ''}` : `${x.total} ep.`));
        const bar = el('div', 'bar'); const i = el('i'); i.style.width = pct(x.watched / (x.total || 1)); bar.append(i); txt.append(bar);
        b.onclick = () => { openSeries = x.key; renderSeries(); window.scrollTo(0, 0); };
      } else {
        txt.append(el('small', null, [x.year, x.watched ? '✓' : x.resume ? pct(x.progress) : ''].filter(Boolean).join(' · ')));
        if (x.progress && !x.watched) { const bar = el('div', 'bar'); const i = el('i'); i.style.width = pct(x.progress); bar.append(i); txt.append(bar); }
        b.onclick = () => play(x.file);
      }
      b.append(thumb(x.image, x.title), txt);
      li.append(b);
      list.append(li);
    }
  }

  function renderSeries() {
    const s = lib && lib.series.find((x) => x.key === openSeries);
    if (!s) { openSeries = null; renderLibrary(); return; }
    $('libTop').hidden = true;
    $('seriesView').hidden = false;
    $('seriesTitle').textContent = s.title;
    $('seriesSub').textContent = `${s.watched} / ${s.total} ep.`;
    $('seriesImg').hidden = !s.image;
    if (s.image) $('seriesImg').src = `${base}/img-${s.image}.jpg`;
    const nb = $('seriesNext');
    nb.hidden = !s.next;
    if (s.next) {
      nb.textContent = `▶ ${s.next.code}${s.next.title ? ' · ' + s.next.title : ''}`;
      nb.onclick = () => play(s.next.file);
    }
    const box = $('seasons');
    box.innerHTML = '';
    for (const g of s.seasons) {
      const sec = el('div', 'season');
      sec.append(el('h3', null, `${$('seasons').dataset.season || 'Sezonul'} ${g.season}`));
      for (const e of g.episodes) {
        const b = el('button', 'ep' + (e.watched ? ' done' : '') + (e.playing ? ' playing' : ''));
        b.append(el('span', 'code', e.code), el('span', 't', e.title || ''), el('span', 'st', e.playing ? '▶' : e.watched ? '✓' : e.progress ? pct(e.progress) : ''));
        b.onclick = () => play(e.file);
        sec.append(b);
      }
      box.append(sec);
    }
  }

  async function play(file) {
    await cmd('playFile', file);
    showTab('now');
  }

  $('seriesBack').onclick = () => { openSeries = null; renderLibrary(); };
  $('libSearch').oninput = () => renderLibrary();
  document.querySelectorAll('.seg-btn').forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.kind;
      kindChosen = true;
      document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x === b));
      renderLibrary();
    };
  });

  // ---------- Torrente ----------
  let tors = null;
  let openTor = null;
  let torTimer = null;
  let torKey = '';
  const mb = (n) => (n / 1e6 >= 1000 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e6) + ' MB');

  let torSeq = 0;
  async function loadTorrents() {
    clearTimeout(torTimer);
    const seq = ++torSeq; // doar cererea cea mai nouă programează următoarea: o singură buclă
    try {
      const r = await fetch(base + '/torrents', { cache: 'no-store' });
      if (r.ok) {
        const text = await r.text();
        // aceeași listă sau degetul pe ecran: nu refacem nimic
        if (text !== torKey && !touching) { torKey = text; tors = JSON.parse(text); renderTorrents(); }
        else if (!tors) { tors = JSON.parse(text); renderTorrents(); }
      }
    } catch (_) { /* rămâne lista veche */ }
    // cât fila e deschisă: progresul descărcării, o dată la 2 secunde
    if (seq === torSeq && !$('torView').hidden && !document.hidden) torTimer = setTimeout(loadTorrents, 2000);
  }

  function renderTorrents() {
    if (!tors) return;
    if (openTor && !tors.some((t) => t.infoHash === openTor)) openTor = null;
    $('torTop').hidden = !!openTor;
    $('torDetail').hidden = !openTor;
    if (openTor) { renderTorDetail(tors.find((t) => t.infoHash === openTor)); return; }
    const list = $('torList');
    list.innerHTML = '';
    $('torNone').hidden = tors.length > 0;
    const d = $('torDetail').dataset;
    for (const t of tors) {
      const li = el('li');
      const playing = t.items.find((x) => x.playing);
      const dl = t.items.find((x) => x.downloading);
      const b = el('button', 'lib-item' + (playing ? ' playing' : ''));
      const txt = el('span', 'txt');
      txt.append(el('b', null, t.title));
      const next = t.items.find((x) => x.index === t.next);
      const info = playing ? d.now + (playing.code ? ' · ' + playing.code : '')
        : dl ? `${d.dl} ${pct(dl.downloaded)}${t.active ? ' · ' + (t.active.down / 1e6).toFixed(1) + ' MB/s' : ''}`
          : [t.kind === 'series' ? `${t.items.length} ep.` : '', next ? next.code : '', mb(t.length)].filter(Boolean).join(' · ');
      txt.append(el('small', null, info));
      if (dl) { const bar = el('div', 'bar'); const i = el('i'); i.style.width = pct(dl.downloaded); bar.append(i); txt.append(bar); }
      b.append(t.image ? thumb(t.image, t.title) : el('span', 'thumb tor', t.kind === 'series' ? '☰' : '▶'), txt);
      b.onclick = () => { openTor = t.infoHash; renderTorrents(); window.scrollTo(0, 0); };
      li.append(b);
      list.append(li);
    }
  }

  function renderTorDetail(t) {
    const d = $('torDetail').dataset;
    $('torTitle').textContent = t.title;
    $('torImg').hidden = !t.image;
    if (t.image && !$('torImg').src.endsWith(`/img-${t.image}.jpg`)) $('torImg').src = `${base}/img-${t.image}.jpg`;
    $('torSub').textContent = [t.year, t.kind === 'series' ? `${t.watched} / ${t.items.length} ep.` : '', mb(t.length),
      t.active ? `↓ ${(t.active.down / 1e6).toFixed(1)} MB/s · ${t.active.peers}` : ''].filter(Boolean).join(' · ');
    const target = t.items.find((x) => x.index === t.next) || (t.kind === 'movie' ? t.items[0] : null);
    const nb = $('torNext');
    nb.hidden = !target || target.playing;
    if (target) {
      nb.textContent = `▶ ${target.code || target.title}${target.code && target.title ? ' · ' + target.title : ''}`;
      nb.onclick = () => playTor(t, target);
    }
    const box = $('torSeasons');
    box.innerHTML = '';
    const groups = [];
    for (const x of t.items) {
      const key = x.kind === 'episode' ? x.season : 0;
      let g = groups.find((y) => y.key === key);
      if (!g) { g = { key, items: [] }; groups.push(g); }
      g.items.push(x);
    }
    for (const g of groups) {
      const sec = el('div', 'season');
      if (g.key) sec.append(el('h3', null, `${d.season} ${g.key}`));
      for (const x of g.items) {
        const b = el('button', 'ep' + (x.watched ? ' done' : '') + (x.playing ? ' playing' : '') + (x.downloading ? ' downloading' : ''));
        const st = x.playing ? '▶' : x.downloading ? pct(x.downloaded) : x.watched ? '✓' : x.progress ? pct(x.progress) : x.downloaded >= 1 ? '↓' : '';
        b.append(el('span', 'code', x.code || ''), el('span', 't', x.title || ''), el('span', 'st', st));
        b.onclick = () => playTor(t, x);
        const row = el('div', 'ep-wrap');
        row.append(b);
        if (!x.playing && x.downloaded < 1) {
          const on = !x.downloading;
          const d = el('button', 'ep-dl' + (on ? '' : ' on'), on ? '↓' : '■');
          d.setAttribute('aria-label', on ? $('torDetail').dataset.get : $('torDetail').dataset.stop);
          d.onclick = async () => {
            d.disabled = true;
            await cmd('torrentDownload', { infoHash: t.infoHash, index: x.index, on });
            torKey = '';
            await loadTorrents();
          };
          row.append(d);
        }
        sec.append(row);
      }
      box.append(sec);
    }
  }

  async function playTor(t, x) {
    await cmd('playTorrent', { infoHash: t.infoHash, index: x.index });
    showTab('now');
  }

  $('torBack').onclick = () => { openTor = null; renderTorrents(); };
  $('torForm').onsubmit = async (e) => {
    e.preventDefault();
    const src = $('torSource').value.trim();
    if (!src) return;
    const btn = $('torOpen');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = btn.dataset.busy;
    $('torErr').hidden = true;
    try {
      const r = await fetch(base + '/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'openTorrent', value: src }) });
      const out = r.ok ? await r.json() : null;
      if (out && out.error) { $('torErr').textContent = out.error; $('torErr').hidden = false; }
      else {
        $('torSource').value = '';
        await loadTorrents();
        if (tors && tors[0]) { openTor = tors[0].infoHash; renderTorrents(); }
      }
    } catch (_) { /* fără conexiune */ }
    finally { btn.disabled = false; btn.textContent = label; }
  };

  // sfatul „pune pe ecranul de start”, o singură dată, doar în browser (nu în aplicația deja adăugată)
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  let dismissed = false;
  try { dismissed = localStorage.getItem('trully-install-tip') === '1'; } catch (_) {}
  if (!standalone && !dismissed) {
    if (/iPhone|iPad|iPod/.test(navigator.userAgent)) $('installHow').textContent = $('installHow').dataset.ios || $('installHow').textContent;
    $('install').hidden = false;
  }
  $('installClose').onclick = () => {
    $('install').hidden = true;
    try { localStorage.setItem('trully-install-tip', '1'); } catch (_) {}
  };
  connect();
})();
