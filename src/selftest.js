// Doar pentru dezvoltare (TRULLY_SELFTEST=<json>, aplicație nepachetată): rulează un scenariu
// pe un televizor real, prin aceleași funcții ca interfața, și scrie ce se întâmplă.
// cfg: { device, files: [...], scenario: 'basic' | 'surround' | ..., watch, addByIp: [adrese] }
module.exports = function selftest({ addToQueue, getCur, discovery, play, ipcMain, app, getDevice, tvAppReady, tvRequest, tvPower, remoteIdentity }) {
  const cfg = JSON.parse(process.env.TRULLY_SELFTEST);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const invoke = (ch, arg) => ipcMain._invokeHandlers.get(ch)({ sender: null }, arg);
  const t0 = Date.now();
  const out = (...a) => console.log(`[test ${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

  // Aprinderea televizorului (cfg.deviceId = 'trullytv:<id>'), fără film: exact ce face Play cu televizorul stins,
  // apoi un minut în care urmărim ce spune televizorul (pornit / standby) și dacă aplicația e pe ecran.
  if (cfg.scenario === 'wake') {
    (async () => {
      await sleep(3000); // descoperirea din rețea, ca la o pornire obișnuită
      const d = getDevice(cfg.deviceId);
      if (!d) throw new Error('televizorul nu e cunoscut: ' + cfg.deviceId);
      out('înainte:', d.name, '| televizorul spune:', await tvPower(d).catch((e) => 'eroare ' + e.message));
      const ts = Date.now();
      try { await tvAppReady(d); out(`tvAppReady gata după ${((Date.now() - ts) / 1000).toFixed(1)} s`); }
      catch (e) { out('tvAppReady EȘEC:', e.message); }
      for (let i = 0; i < 12; i++) {
        const info = await tvRequest(d, null, 'GET', '/info', null, 2500).catch(() => null);
        const power = await tvPower(d).catch((e) => 'eroare ' + e.message);
        out(`+${((Date.now() - ts) / 1000).toFixed(0)}s televizorul: ${power} | aplicația: ${info ? (info.foreground === false ? 'pornită, nu e pe ecran' : 'pe ecran') : 'nu răspunde'}`);
        await sleep(5000);
      }
    })().catch((e) => out('EȘEC', e && e.stack || e)).finally(() => setTimeout(() => app.quit(), 1500));
    return;
  }

  // Doar tasta de pornire, cu modulul de telecomandă cfg.module (de exemplu versiunea veche, pentru comparație):
  // wake(), conexiunea ținută deschisă cfg.hold ms, apoi ce spune televizorul timp de 30 s.
  if (cfg.scenario === 'remote') {
    (async () => {
      await sleep(3000);
      const d = getDevice(cfg.deviceId);
      const { TvRemote } = require(cfg.module);
      const r = new TvRemote(d.address, remoteIdentity());
      const msgs = [];
      r.on('start', (s) => msgs.push('start=' + s));
      // ordinea mesajelor de la televizor (câmpurile de nivel 1), cu ms de la conectare
      const { decode } = require(cfg.module)._test;
      const tc = Date.now();
      const orig = r._onMessage.bind(r);
      r._onMessage = (msg, onReady) => {
        msgs.push(`${Object.keys(decode(msg)).join('+')}@${Date.now() - tc}`);
        return orig(msg, () => { msgs.push(`gata@${Date.now() - tc}`); onReady(); });
      };
      const origSend = r._send.bind(r);
      r._send = (fields) => { msgs.push(`trimis ${fields[0][0]}@${Date.now() - tc}`); return origSend(fields); };
      if (cfg.delay) { await r.connect(); await sleep(cfg.delay); } // pauză între conectare și tastă
      const w = cfg.action === 'standby' ? await r.standby() : await r.wake();
      out('wake() a întors:', JSON.stringify(w), '| stare înainte:', r.started, '| socket:', r.socket ? (r.socket.destroyed ? 'distrus' : 'deschis') : 'null');
      await sleep(cfg.hold || 0);
      out('după', cfg.hold || 0, 'ms socket:', r.socket ? (r.socket.destroyed ? 'distrus' : 'deschis') : 'null', '| mesaje:', msgs.join(' '));
      r.close();
      for (let i = 0; i < 6; i++) { await sleep(5000); out('televizorul:', await tvPower(d).catch((e) => 'eroare ' + e.message)); }
    })().catch((e) => out('EȘEC', e && e.stack || e)).finally(() => setTimeout(() => app.quit(), 1500));
    return;
  }
  const status = async () => { const s = getCur().session; return s ? s.status() : null; };

  const waitPlaying = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const st = await status().catch(() => null);
      if (st && st.playerState === 'PLAYING' && st.currentTime > 0.5) return st;
      await sleep(500);
    }
    return status().catch(() => null);
  };

  // „Acest calculator” (libmpv pe Windows): pornește cfg.files[0] de la cfg.start, derulează, pune pauză,
  // reia și oprește; scrie stările și salvează o captură a ferestrei în cfg.shot (dacă e dat).
  if (cfg.scenario === 'local') {
    (async () => {
      await sleep(1500);
      if (cfg.settings) await invoke('settings:set', cfg.settings);
      addToQueue(cfg.files);
      const dev = getDevice('local');
      out('dispozitiv:', JSON.stringify({ native: dev.native }));
      const t = Date.now();
      await play({ index: 0, deviceId: 'local', startAt: cfg.start || 0 });
      let st = await waitPlaying(30000);
      { const se = getCur().session; if (se && se.get) out('libmpv: aid', se.get('aid'), '| limba', se.get('current-tracks/audio/lang'), '| sid', se.get('sid'), '| audioIndex Trully', getCur().audioIndex); }
      out(`pornit în ${((Date.now() - t) / 1000).toFixed(1)} s | mod ${getCur().mode} (${getCur().audioLabel || '-'}) | ${st && st.playerState} la ${st && st.currentTime.toFixed(1)}s`);
      await sleep(cfg.watch || 4000);
      if (cfg.audio != null) {
        await invoke('track:audio', cfg.audio);
        await sleep(2500);
        const se = getCur().session;
        out('după schimbarea pistei audio în', cfg.audio, '→ libmpv: aid', se.get('aid'), '| limba', se.get('current-tracks/audio/lang'), '| audioIndex Trully', getCur().audioIndex);
      }
      if (cfg.shot) {
        const { BrowserWindow } = require('electron');
        const img = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
        require('fs').writeFileSync(cfg.shot, img.toPNG());
        out('captură:', cfg.shot);
      }
      await invoke('control', { action: 'seek', value: (cfg.start || 0) + 60 });
      await sleep(2500);
      st = await status();
      out('după derulare +60 s:', st && st.playerState, st && st.currentTime.toFixed(1));
      await invoke('control', { action: 'pause' });
      await sleep(1000);
      st = await status();
      out('după pauză:', st && st.playerState);
      await invoke('control', { action: 'play' });
      await sleep(1500);
      st = await status();
      out('după reluare:', st && st.playerState, st && st.currentTime.toFixed(1));
      await invoke('control', { action: 'stop' });
      await sleep(1000);
      out('oprit; sesiune:', getCur().session ? 'încă deschisă' : 'închisă');
    })().catch((e) => out('EȘEC', e && e.stack || e)).finally(() => setTimeout(() => app.quit(), 1500));
    return;
  }

  async function basic(dev) {
    await play({ index: 0, deviceId: dev.id, startAt: 0 });
    let st = await waitPlaying(30000);
    out('fișier 1 mod:', getCur().mode, '| stare:', st && st.playerState, '| poziție:', st && st.currentTime.toFixed(1), '| subtitrare activă:', JSON.stringify(st && st.activeTrackIds));
    const thumb = await invoke('thumb', 30);
    out('miniatură la 30s:', thumb ? Math.round(thumb.length * 0.75 / 1024) + ' KB jpeg' : 'nimic');
    await invoke('control', { action: 'seek', value: 60 });
    await sleep(2000);
    st = await waitPlaying(20000);
    await sleep(2000);
    st = await status();
    out('după derulare la 60s:', st && st.playerState, st && st.currentTime.toFixed(1));

    await play({ index: 1, deviceId: dev.id, startAt: 0 });
    st = await waitPlaying(30000);
    out('fișier 2 mod:', getCur().mode, '| stare:', st && st.playerState, '| opțiuni subtitrare:', getCur().choices.map((c) => c.id).join(', '));
    await invoke('track:subtitle', 'ocr:0');
    for (let i = 0; i < 120 && getCur().subtitle !== 'ocr:0'; i++) await sleep(500);
    st = await waitPlaying(30000);
    out('după OCR: subtitrare', getCur().subtitle, '| piste active pe TV:', JSON.stringify(st && st.activeTrackIds), '| stare', st && st.playerState);
  }

  async function surround(dev) {
    for (let i = 0; i < cfg.files.length; i++) {
      const t = Date.now();
      await play({ index: i, deviceId: dev.id, startAt: 0 });
      const st = await waitPlaying(120000);
      out(`fișier ${i + 1}: mod ${getCur().mode} (${getCur().audioLabel || '-'}) | pornit în ${((Date.now() - t) / 1000).toFixed(1)} s | stare ${st && st.playerState} la ${st && st.currentTime.toFixed(1)}s`);
      if (i === 0 && !cfg.monitor) {
        await sleep(6000);
        await invoke('control', { action: 'seek', value: 30 });
        await sleep(2500);
        const s2 = await waitPlaying(15000);
        out('  după derulare la 30s:', s2 && s2.playerState, s2 && s2.currentTime.toFixed(1));
      }
      // urmărește schimbările de mod (ex. stereo → Dolby când e gata copia)
      if (cfg.monitor) {
        let last = '';
        const end = Date.now() + cfg.monitor * 1000;
        while (Date.now() < end) {
          const c = getCur();
          const s3 = await status().catch(() => null);
          const now = `mod ${c.mode} (${c.audioLabel || 'stereo'})`;
          if (now !== last) { out(`  → ${now} | TV: ${s3 && s3.playerState} la ${s3 && (s3.currentTime || 0).toFixed(1)}s`); last = now; }
          await sleep(1000);
        }
        const s4 = await status().catch(() => null);
        out(`  la final: ${last} | TV: ${s4 && s4.playerState} la ${s4 && (s4.currentTime || 0).toFixed(1)}s`);
      }
      await sleep(cfg.watch || 10000);
    }
  }

  // Biblioteca: pornește un episod ca butonul „Continuă”, verifică episodul următor și trecerea la el.
  async function libraryFlow(dev) {
    const lib = await invoke('library:get');
    const s = lib.series[0];
    const ep = s.episodes.find((e) => !e.watched) || s.episodes[0];
    out(`bibliotecă: ${lib.series.length} seriale, ${lib.movies.length} filme; continui: ${lib.continue && lib.continue.code}`);
    await invoke('play:file', { file: ep.file, deviceId: dev.id, fromStart: true });
    let st = await waitPlaying(30000);
    const np = getCur();
    out(`pornit ${ep.code}: mod ${np.mode} | stare ${st && st.playerState} la ${st && st.currentTime.toFixed(1)}s`);
    await sleep(3000);
    await invoke('control', { action: 'next' });
    await sleep(1500);
    st = await waitPlaying(30000);
    out(`după „Următorul”: redă ${require('path').basename(getCur().info.file)} | stare ${st && st.playerState}`);
  }

  // Clicuri pe filme ca din bibliotecă: A, apoi B cât rulează A, apoi C și imediat D (C încă se încarcă).
  async function switching(dev) {
    const name = () => require('path').basename((getCur().info && getCur().info.file) || '-');
    const click = (file) => invoke('play:file', { file, deviceId: dev.id });
    const [a, b, c, d] = cfg.files;
    await click(a);
    let st = await waitPlaying(60000);
    out(`A: redă ${name()} | mod ${getCur().mode} | ${st && st.playerState}`);
    await sleep(4000);
    await click(b);
    st = await waitPlaying(60000);
    out(`B (clic cât rula A): redă ${name()} | mod ${getCur().mode} | ${st && st.playerState}`);
    await sleep(4000);
    const pc = click(c);
    await sleep(1500);
    const pd = click(d);
    await Promise.all([pc, pd]);
    st = await waitPlaying(60000);
    out(`D (clic cât se încărca C): redă ${name()} | mod ${getCur().mode} | ${st && st.playerState}`);
    await sleep(4000);
  }

  // Torrent: deschide, alege fișierul (cfg.pick = regex) și pornește cât se descarcă, apoi derulează.
  async function torrent(dev) {
    const { infoHash } = await invoke('torrent:open', cfg.source);
    const t = (await invoke('torrent:saved')).find((x) => x.infoHash === infoHash);
    out(`torrent „${t.name}”: ${t.items.map((f) => `${f.name} (${Math.round(f.length / 1e6)} MB)`).join(', ')}`);
    const file = t.items.find((f) => cfg.pick && new RegExp(cfg.pick, 'i').test(f.name)) || t.items[0];
    const t0 = Date.now();
    invoke('torrent:play', { infoHash: t.infoHash, index: file.index, deviceId: dev.id }).catch((e) => out('EȘEC play', e.message));
    let st = await waitPlaying(180000);
    out(`${file.name}: mod ${getCur().mode} | pornit în ${((Date.now() - t0) / 1000).toFixed(1)} s | ${st && st.playerState} la ${st && st.currentTime.toFixed(1)}s`);
    await sleep(8000);
    await invoke('control', { action: 'seek', value: cfg.seek || 300 });
    const ts = Date.now();
    await sleep(2000);
    st = await waitPlaying(120000);
    out(`după derulare la ${cfg.seek || 300}s: ${st && st.playerState} la ${st && st.currentTime.toFixed(1)}s (în ${((Date.now() - ts) / 1000).toFixed(1)} s)`);
    await sleep(cfg.watch || 10000);
    // torrent:list a dispărut în 0.10.0; progresul fiecărui fișier și viteza vin din torrent:saved
    const now = (await invoke('torrent:saved')).find((x) => x.infoHash === infoHash);
    const f = now && now.items.find((x) => x.index === file.index);
    const a = now && now.active;
    out('descărcare:', `${file.name} ${((f ? f.downloaded : 0) * 100).toFixed(1)}%`,
      a ? `${(a.down / 1e6).toFixed(1)} MB/s ${a.peers} surse` : 'oprit');
  }

  (async () => {
    for (const ip of cfg.addByIp || []) await invoke('devices:add', ip).then((id) => out('adăugat', ip, id), (e) => out('nu pot adăuga', ip, e.message));
    let dev;
    for (let i = 0; i < 40 && !(dev = discovery.list().find((d) => d.name === cfg.device)); i++) await sleep(250);
    if (!dev) throw new Error('televizorul nu a fost găsit');
    const before = (await invoke('init')).settings;
    if (cfg.settings) await invoke('settings:set', cfg.settings);
    if (cfg.files) addToQueue(cfg.files);
    try {
      await ({ surround, library: libraryFlow, switching, torrent }[cfg.scenario] || basic)(dev);
    } finally {
      // setările utilizatorului rămân cum erau
      if (cfg.settings) await invoke('settings:set', Object.fromEntries(Object.keys(cfg.settings).map((k) => [k, before[k]])));
    }
    await invoke('control', { action: 'stop' });
    out('oprit');
  })().catch((e) => out('EȘEC', e && e.stack || e)).finally(() => setTimeout(() => app.quit(), 1500));
};
