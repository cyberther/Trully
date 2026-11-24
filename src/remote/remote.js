// Telecomanda pe telefon: citește starea de la Trully o dată pe secundă și trimite comenzi.
// Adresa paginii conține codul secret; cererile merg relativ la ea.
(() => {
  const $ = (id) => document.getElementById(id);
  const base = location.pathname.replace(/\/$/, '');
  let st = null;
  let seeking = false;
  let artKey = '';
  let busy = false;

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  };
  const paint = (r) => r.style.setProperty('--pct', ((r.value / (r.max || 1)) * 100) + '%');

  async function cmd(action, value) {
    if (busy && action !== 'seek') return;
    busy = true;
    try {
      const r = await fetch(base + '/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, value }) });
      if (r.ok) render(await r.json());
    } catch (_) { /* reîncercăm la următoarea citire */ }
    finally { busy = false; }
    if (navigator.vibrate) navigator.vibrate(12);
  }

  function render(s) {
    st = s;
    $('err').hidden = true;
    document.documentElement.lang = s.lang || 'ro';
    $('device').textContent = s.device || '';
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
      const key = np.file + '|' + Math.floor((np.position || 0) / 120);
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
      const sl = np.sleep;
      if (document.activeElement !== $('sleep')) $('sleep').value = sl ? String(sl.mode) : '';
      if (sl && sl.endsAt) $('state').textContent += ` · ☾ ${Math.max(1, Math.ceil((sl.endsAt - Date.now()) / 60000))} min`;
      else if (sl) $('state').textContent += ' · ☾';
    }
    const list = $('contList');
    $('cont').hidden = !(s.continue && s.continue.length);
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

  async function poll() {
    try {
      const r = await fetch(base + '/state', { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      render(await r.json());
    } catch (_) {
      $('err').hidden = false;
    }
    setTimeout(poll, document.hidden ? 5000 : 1000);
  }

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
  $('subs').onchange = (e) => cmd('subtitle', e.target.value);
  $('sleep').onchange = (e) => cmd('sleep', e.target.value || null);
  $('seek').oninput = () => { seeking = true; $('pos').textContent = fmt($('seek').value); paint($('seek')); };
  $('seek').onchange = async () => { await cmd('seek', +$('seek').value); setTimeout(() => { seeking = false; }, 1500); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

  // ---------- Bibliotecă ----------
  let lib = null;
  let kind = 'series';
  let openSeries = null;
  const T = (id) => (document.getElementById(id).dataset.t || '');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const pct = (p) => Math.round((p || 0) * 100) + '%';

  function showTab(tab) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $('nowView').hidden = tab !== 'now';
    $('libView').hidden = tab !== 'lib';
    window.scrollTo(0, 0);
    if (tab === 'lib') loadLibrary();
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
    const q = $('libSearch').value.trim().toLowerCase();
    const list = $('libList');
    list.innerHTML = '';
    const items = (kind === 'series' ? lib.series : lib.movies).filter((x) => !q || x.title.toLowerCase().includes(q));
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
      document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x === b));
      renderLibrary();
    };
  });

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
  poll();
})();
