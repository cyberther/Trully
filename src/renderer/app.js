const api = window.zbor;
const $ = (id) => document.getElementById(id);

const state = {
  devices: [], queue: [], np: null, settings: {}, status: { state: 'IDLE' },
  seeking: false, volume: null,
};

const fmt = (t) => {
  t = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};

function toast(msg, kind = 'err', ms = 6000) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast ' + (kind === 'info' ? 'info' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), ms);
}

// ---------- televizoare ----------

function renderDevices() {
  const sel = $('device');
  const prev = sel.value || state.settings.lastDevice;
  sel.innerHTML = '';
  if (!state.devices.length) {
    sel.innerHTML = '<option value="">Caut televizoare…</option>';
    return;
  }
  for (const d of state.devices) {
    const o = document.createElement('option');
    o.value = d.id;
    o.textContent = d.name + (d.group ? ' (grup)' : '') + (d.model && d.model !== 'manual' ? ' · ' + d.model : '');
    sel.appendChild(o);
  }
  if (state.devices.some((d) => d.id === prev)) sel.value = prev;
}

// ---------- coadă ----------

function renderQueue() {
  const ol = $('queue');
  ol.innerHTML = '';
  $('empty').classList.toggle('hidden', state.queue.length > 0);
  state.queue.forEach((q, i) => {
    const li = document.createElement('li');
    li.className = q.current ? 'current' : '';
    li.title = q.file;
    const num = document.createElement('span'); num.className = 'num'; num.textContent = q.current ? '▶' : i + 1;
    const name = document.createElement('span'); name.className = 'name'; name.textContent = q.name;
    const resume = document.createElement('span'); resume.className = 'resume';
    if (q.resume && !q.current) {
      resume.textContent = 'continuă de la ' + fmt(q.resume.pos);
      resume.title = 'Clic dreapta: de la început';
    }
    const rm = document.createElement('button'); rm.className = 'icon remove'; rm.textContent = '✕'; rm.title = 'Scoate din coadă';
    rm.onclick = (e) => { e.stopPropagation(); api.invoke('queue:remove', i); };
    const cc = document.createElement('button'); cc.className = 'ghost small cc'; cc.textContent = 'CC'; cc.title = 'Caută subtitrări online';
    cc.onclick = (e) => { e.stopPropagation(); openSubSearch(q.file); };
    li.append(num, name, resume, cc, rm);
    li.ondblclick = () => playIndex(i);
    li.onclick = () => { if (!state.np) playIndex(i); };
    li.oncontextmenu = (e) => { e.preventDefault(); if (q.resume) api.invoke('queue:resetPosition', i); };
    ol.appendChild(li);
  });
}

function playIndex(i, extra = {}) {
  const deviceId = $('device').value;
  if (!deviceId) return toast('Alege mai întâi un televizor. Dacă nu apare, folosește „+ IP”.');
  api.invoke('play', { index: i, deviceId, ...extra });
}

// ---------- player ----------

function renderNowPlaying() {
  const np = state.np;
  const has = !!np;
  $('npTitle').textContent = has ? np.name : 'Nimic în redare';
  const badge = $('npMode');
  badge.classList.toggle('hidden', !has);
  if (has) {
    const MODES = {
      surround: [np.audioLabel || 'Surround', 'copy', 'Sunetul surround merge direct spre soundbar / receiver'],
      direct: ['Direct', '', 'Fișierul merge pe televizor așa cum e'],
      copy: ['Video copiat', 'copy', 'Imaginea merge neschimbată; Zbor convertește doar sunetul (aproape fără procesor)'],
      hls: ['Transcodare', 'hls', 'Zbor convertește fișierul din mers pentru televizor'],
    };
    const [text, cls, title] = MODES[np.mode] || MODES.hls;
    badge.textContent = text;
    badge.className = 'badge ' + cls;
    badge.title = title;
  }
  for (const id of ['audio', 'subs', 'pickSub', 'osOpen', 'subMinus', 'subPlus', 'seek']) $(id).disabled = !has;

  const audio = $('audio');
  audio.innerHTML = '';
  (has ? np.audio : []).forEach((a) => {
    const o = document.createElement('option');
    o.value = a.index;
    o.textContent = [a.language && a.language.toUpperCase(), a.title, a.codec, a.channels > 2 ? a.channels + 'ch' : ''].filter(Boolean).join(' · ') || 'Pista ' + (a.index + 1);
    audio.appendChild(o);
  });
  if (has) audio.value = np.audioIndex;
  audio.disabled = !has || np.audio.length < 2;

  const subs = $('subs');
  subs.innerHTML = '';
  (has ? np.subtitles : []).forEach((s) => {
    const o = document.createElement('option'); o.value = s.id; o.textContent = s.label; subs.appendChild(o);
  });
  if (has) subs.value = np.subtitle;
  $('subOffset').textContent = (has ? np.subOffset : 0).toFixed(1) + 's';
  if (has) { $('seek').max = Math.floor(np.duration || 0); $('tDur').textContent = fmt(np.duration); }
}

const STATE_LABEL = {
  PLAYING: 'Redă', PAUSED: 'Pauză', BUFFERING: 'Se încarcă…', IDLE: '', LOADING: 'Pornește…',
  DISCONNECTED: 'Deconectat', ERROR: 'Eroare',
};

function renderStatus() {
  const st = state.status;
  $('npState').textContent = (st.state === 'LOADING' && st.message) || (STATE_LABEL[st.state] ?? st.state ?? '');
  if (st.state === 'LOADING' && st.title) $('npTitle').textContent = st.title;
  $('playPause').textContent = st.state === 'PLAYING' || st.state === 'BUFFERING' ? '❚❚' : '▶';
  if (!state.seeking && st.position != null) {
    $('seek').value = Math.floor(st.position);
    $('tPos').textContent = fmt(st.position);
  }
  if (st.duration) { $('seek').max = Math.floor(st.duration); $('tDur').textContent = fmt(st.duration); }
  if (st.state === 'IDLE' && !state.np) { $('seek').value = 0; $('tPos').textContent = '0:00'; $('tDur').textContent = '0:00'; }
}

// ---------- evenimente ----------

api.on('devices', (d) => { state.devices = d; renderDevices(); });
api.on('queue', (q) => { state.queue = q; renderQueue(); });
api.on('nowPlaying', (np) => { state.np = np; renderNowPlaying(); });
api.on('status', (st) => {
  state.status = { ...state.status, message: undefined, ...st };
  if (st.state === 'ERROR' || st.state === 'DISCONNECTED') {
    if (st.message) toast(st.message);
  }
  renderStatus();
});
api.on('volume', (v) => {
  if (!v) return;
  state.volume = v;
  if (document.activeElement !== $('vol')) $('vol').value = Math.round((v.level || 0) * 100);
  $('mute').textContent = v.muted ? '🔇︎' : '🔊︎';
});
api.on('toast', (msg) => toast(msg, 'info', 7000));
api.on('ocr', (o) => {
  if (o.error) return toast('Recunoașterea subtitrării a eșuat: ' + o.error);
  if (o.done) return toast('Subtitrarea a fost recunoscută. O pornesc pe televizor…', 'info', 4000);
  const phase = o.pct < 50 ? 'citesc imaginile' : 'recunosc textul';
  toast(`Subtitrare prin OCR: ${phase}… ${o.pct}%`, 'info', 120000);
});
api.on('encoder', (e) => {
  $('sEncoder').textContent = ({ h264_nvenc: 'NVIDIA NVENC (hardware)', h264_qsv: 'Intel Quick Sync (hardware)', h264_amf: 'AMD AMF (hardware)', libx264: 'x264 (procesor)' })[e] || e;
});
api.on('log', (line) => {
  const el = $('log');
  el.textContent = (el.textContent + new Date().toLocaleTimeString() + '  ' + line + '\n').slice(-20000);
  el.scrollTop = el.scrollHeight;
});

$('device').onchange = () => api.invoke('settings:set', { lastDevice: $('device').value });
$('refresh').onclick = async () => { state.devices = await api.invoke('devices:refresh'); renderDevices(); toast('Caut televizoare în rețea…', 'info', 2500); };
$('addIp').onclick = () => { $('ipInput').value = ''; $('ipDialog').showModal(); };
$('ipDialog').addEventListener('close', async () => {
  if ($('ipDialog').returnValue !== 'ok') return;
  try {
    const id = await api.invoke('devices:add', $('ipInput').value.trim());
    $('device').value = id;
    api.invoke('settings:set', { lastDevice: id });
  } catch (e) { toast(String(e.message || e).replace(/^.*Error: /, '')); }
});

$('addFiles').onclick = () => api.invoke('files:pick', {});
$('addFolder').onclick = () => api.invoke('files:pick', { folder: true });
$('clearQueue').onclick = () => api.invoke('queue:clear');

$('playPause').onclick = () => {
  const s = state.status.state;
  if (!state.np) { if (state.queue.length) playIndex(0); return; }
  api.invoke('control', { action: s === 'PLAYING' || s === 'BUFFERING' ? 'pause' : 'play' });
};
$('stop').onclick = () => api.invoke('control', { action: 'stop' });
$('back').onclick = () => api.invoke('control', { action: 'skip', value: -10 });
$('fwd').onclick = () => api.invoke('control', { action: 'skip', value: 30 });
$('next').onclick = () => api.invoke('control', { action: 'next' });
$('prev').onclick = () => api.invoke('control', { action: 'prev' });

const seek = $('seek');
seek.oninput = () => { state.seeking = true; $('tPos').textContent = fmt(+seek.value); };
seek.onchange = async () => {
  await api.invoke('control', { action: 'seek', value: +seek.value });
  setTimeout(() => { state.seeking = false; }, 1500);
};

let volTimer;
$('vol').oninput = () => {
  clearTimeout(volTimer);
  volTimer = setTimeout(() => api.invoke('control', { action: 'volume', value: $('vol').value / 100 }), 120);
};
$('mute').onclick = () => api.invoke('control', { action: 'mute', value: !(state.volume && state.volume.muted) });

$('audio').onchange = () => api.invoke('track:audio', +$('audio').value);
$('subs').onchange = () => api.invoke('track:subtitle', $('subs').value);
$('pickSub').onclick = () => api.invoke('subtitle:pick');
$('subMinus').onclick = () => state.np && api.invoke('subtitle:offset', state.np.subOffset - 0.5);
$('subPlus').onclick = () => state.np && api.invoke('subtitle:offset', state.np.subOffset + 0.5);

// ---------- previzualizare la derulare ----------

const thumbs = { pending: false, want: null, last: null };
function seekTimeAt(clientX) {
  const r = seek.getBoundingClientRect();
  const thumbW = 16; // lățimea bulinei: valoarea 0/max e la jumătatea ei
  const frac = Math.min(1, Math.max(0, (clientX - r.left - thumbW / 2) / (r.width - thumbW)));
  return { t: frac * (+seek.max || 0), x: thumbW / 2 + frac * (r.width - thumbW) };
}
async function pumpThumb() {
  if (thumbs.pending || thumbs.want == null) return;
  const t = thumbs.want;
  thumbs.want = null;
  thumbs.pending = true;
  try {
    const url = await api.invoke('thumb', t);
    if (url && !$('preview').classList.contains('hidden')) $('previewImg').src = url;
  } catch (_) {}
  thumbs.pending = false;
  pumpThumb();
}
function showPreview(clientX) {
  if (!state.np || seek.disabled || !(+seek.max)) return;
  const { t, x } = seekTimeAt(clientX);
  const p = $('preview');
  p.classList.remove('hidden');
  const r = seek.getBoundingClientRect();
  p.style.left = Math.min(r.width - 120, Math.max(120, x)) + 'px';
  $('previewTime').textContent = fmt(t);
  const key = Math.round(t / 2) * 2;
  if (key !== thumbs.last) { thumbs.last = key; thumbs.want = key; pumpThumb(); }
}
seek.addEventListener('mousemove', (e) => showPreview(e.clientX));
seek.addEventListener('mouseleave', () => { if (!state.seeking) $('preview').classList.add('hidden'); });
seek.addEventListener('input', () => {
  const r = seek.getBoundingClientRect();
  const frac = (+seek.value) / (+seek.max || 1);
  showPreview(r.left + 8 + frac * (r.width - 16));
});
seek.addEventListener('change', () => setTimeout(() => $('preview').classList.add('hidden'), 400));

// ---------- OpenSubtitles ----------

const LANG_NAMES = { ro: 'română', en: 'engleză', fr: 'franceză', de: 'germană', es: 'spaniolă', it: 'italiană', hu: 'maghiară' };
const osState = { file: null };

function renderQuota(st) {
  if (!st) return;
  $('osQuota').textContent = st.user
    ? `Conectat ca ${st.user}` + (st.remaining != null ? ` · ${st.remaining} descărcări rămase azi` : '')
    : 'Neconectat: OpenSubtitles permite puține descărcări pe zi fără cont';
}

async function openSubSearch(file) {
  osState.file = file;
  const st = await api.invoke('os:status');
  $('osFor').textContent = file.split(/[\\/]/).pop();
  $('osQuery').value = '';
  $('osQuery').placeholder = 'Titlu (gol = după numele fișierului)';
  $('osQLangs').value = st.languages || 'ro,en';
  $('osResults').innerHTML = '';
  renderQuota(st);
  $('osDialog').showModal();
  if (!st.hasKey) {
    $('osMsg').textContent = 'Adaugă mai întâi cheia API în Setări → OpenSubtitles.';
    return;
  }
  runSubSearch();
}

async function runSubSearch() {
  const msg = $('osMsg');
  const list = $('osResults');
  msg.textContent = 'Caut…';
  list.innerHTML = '';
  try {
    const q = $('osQuery').value.trim();
    const r = await api.invoke('os:search', { file: osState.file, query: q || null, languages: $('osQLangs').value });
    if (!q && r.query) $('osQuery').placeholder = r.query;
    renderQuota(r.status);
    const exact = r.items.filter((i) => i.hashMatch).length;
    msg.textContent = r.items.length
      ? `${r.items.length} rezultate` + (exact ? `, ${exact} potrivite exact cu fișierul tău (sincronizate)` : '') + '.'
      : 'Nimic găsit. Încearcă alt titlu sau alte limbi.';
    for (const it of r.items) {
      const li = document.createElement('li');
      const lang = document.createElement('span'); lang.className = 'lang'; lang.textContent = it.language; lang.title = LANG_NAMES[it.language] || it.language;
      const rel = document.createElement('span'); rel.className = 'rel'; rel.textContent = it.release; rel.title = it.release + (it.title ? '\n' + it.title : '');
      const tags = [];
      if (it.hashMatch) tags.push(['match', 'potrivire exactă']);
      if (it.hearingImpaired) tags.push(['', 'pt. surzi']);
      if (it.machine) tags.push(['warn', 'traducere automată']);
      if (it.parts > 1) tags.push(['warn', it.parts + ' CD']);
      tags.forEach(([cls, text]) => { const t = document.createElement('span'); t.className = 'tag ' + cls; t.textContent = text; rel.appendChild(t); });
      const meta = document.createElement('span'); meta.className = 'meta'; meta.textContent = it.downloads.toLocaleString('ro-RO') + ' desc.';
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'small'; btn.textContent = 'Descarcă';
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = '…';
        try {
          const d = await api.invoke('os:download', { file: osState.file, fileId: it.fileId, language: it.language });
          renderQuota(d.status);
          btn.textContent = '✓';
          toast('Subtitrare salvată: ' + d.path.split(/[\\/]/).pop(), 'info', 4000);
          setTimeout(() => $('osDialog').close(), 600);
        } catch (e) {
          btn.disabled = false; btn.textContent = 'Descarcă';
          msg.textContent = cleanErr(e);
        }
      };
      li.append(lang, rel, meta, btn);
      list.appendChild(li);
    }
  } catch (e) {
    msg.textContent = cleanErr(e);
  }
}

const cleanErr = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

$('osOpen').onclick = () => state.np && openSubSearch(state.queue[state.np.index].file);
$('osForm').addEventListener('submit', (e) => {
  if (e.submitter && e.submitter.value === 'search') { e.preventDefault(); runSubSearch(); }
});

// ---------- setări ----------

async function renderOs() {
  const st = await api.invoke('os:status');
  $('osLoggedOut').classList.toggle('hidden', !!st.user);
  $('osLoggedIn').classList.toggle('hidden', !st.user);
  $('osWho').textContent = st.user ? `Conectat ca ${st.user}` + (st.remaining != null ? ` · ${st.remaining} descărcări rămase` : '') : '';
}
$('osKey').onchange = () => saveSetting({ osApiKey: $('osKey').value.trim() });
$('osLangs').onchange = () => saveSetting({ subLanguages: $('osLangs').value.trim() || 'ro,en' });
$('osLogin').onclick = async () => {
  const btn = $('osLogin');
  btn.disabled = true;
  try {
    await api.invoke('os:login', { username: $('osUser').value.trim(), password: $('osPass').value });
    $('osPass').value = '';
    renderOs();
  } catch (e) { toast(cleanErr(e)); }
  btn.disabled = false;
};
$('osLogout').onclick = async () => { await api.invoke('os:logout'); renderOs(); };
$('sCopy').onchange = () => saveSetting({ copyVideo: $('sCopy').checked });
$('sAudio').onchange = () => saveSetting({ audioSystem: $('sAudio').value });
const AUDIO_HINTS = {
  stereo: 'Sunetul filmelor convertite e stereo. Filmele redate direct își păstrează sunetul original.',
  dd: 'Sunetul Dolby Digital (AC3) merge neschimbat spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital 5.1 înainte de redare (durează puțin la început).',
  ddp: 'Dolby Digital și Dolby Digital Plus (inclusiv Atmos din DD+) merg neschimbate spre soundbar. DTS, TrueHD și celelalte se convertesc în Dolby Digital Plus 5.1 înainte de redare. Chromecast nu transmite DTS.',
};

function renderSettings() {
  const s = state.settings;
  $('sMaxHeight').value = String(s.maxHeight);
  $('sForce').checked = !!s.forceTranscode;
  $('sCopy').checked = s.copyVideo !== false;
  $('sAudio').value = s.audioSystem || 'stereo';
  $('sAudioHint').textContent = AUDIO_HINTS[$('sAudio').value];
  $('osKey').value = s.osApiKey || '';
  $('osLangs').value = s.subLanguages || 'ro,en';
  renderOs();
  $('sSubSize').value = s.subSize;
  $('sSubSizeVal').textContent = Math.round(s.subSize * 100) + '%';
  $('sSubBg').checked = !!s.subBackground;
}
$('openSettings').onclick = () => { renderSettings(); $('settings').showModal(); };
const saveSetting = async (patch, restyle) => {
  state.settings = await api.invoke('settings:set', patch);
  renderSettings();
  if (restyle) api.invoke('subtitle:style');
};
$('sMaxHeight').onchange = () => saveSetting({ maxHeight: +$('sMaxHeight').value });
$('sForce').onchange = () => saveSetting({ forceTranscode: $('sForce').checked });
$('sSubSize').oninput = () => { $('sSubSizeVal').textContent = Math.round($('sSubSize').value * 100) + '%'; };
$('sSubSize').onchange = () => saveSetting({ subSize: +$('sSubSize').value }, true);
$('sSubBg').onchange = () => saveSetting({ subBackground: $('sSubBg').checked }, true);

// ---------- drag & drop ----------

const drop = $('drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
drop.addEventListener('drop', (e) => {
  const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
  if (paths.length) api.invoke('queue:add', paths);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

// ---------- taste ----------

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (document.querySelector('dialog[open]')) return;
  if (e.code === 'Space') { e.preventDefault(); $('playPause').click(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? -60 : -10 }); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); api.invoke('control', { action: 'skip', value: e.shiftKey ? 60 : 30 }); }
  else if (e.code === 'ArrowUp') { e.preventDefault(); $('vol').value = Math.min(100, +$('vol').value + 5); $('vol').oninput(); }
  else if (e.code === 'ArrowDown') { e.preventDefault(); $('vol').value = Math.max(0, +$('vol').value - 5); $('vol').oninput(); }
});

// ---------- pornire ----------

(async () => {
  const init = await api.invoke('init');
  Object.assign(state, { devices: init.devices, queue: init.queue, np: init.nowPlaying, settings: init.settings });
  $('version').textContent = 'Zbor ' + init.version;
  renderDevices(); renderQueue(); renderNowPlaying(); renderStatus();
})();
