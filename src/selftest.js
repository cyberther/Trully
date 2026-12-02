// Doar pentru dezvoltare (TRULLY_SELFTEST=<json>, aplicație nepachetată): rulează un scenariu
// pe un televizor real, prin aceleași funcții ca interfața, și scrie ce se întâmplă.
// cfg: { device, files: [...], scenario: 'basic' | 'surround' | 'mirror' | ..., watch, addByIp: [adrese], mirrors: [nume] }
module.exports = function selftest({ addToQueue, getCur, discovery, play, ipcMain, app }) {
  const cfg = JSON.parse(process.env.TRULLY_SELFTEST);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const invoke = (ch, arg) => ipcMain._invokeHandlers.get(ch)({ sender: null }, arg);
  const t0 = Date.now();
  const out = (...a) => console.log(`[test ${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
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
    const list = await invoke('torrent:list');
    out('descărcare:', list.map((x) => `${x.name} ${(x.progress * 100).toFixed(1)}% ${(x.down / 1e6).toFixed(1)} MB/s ${x.peers} surse`).join('; '));
  }

  // Redare simultană: dispozitivul cfg.device e principalul, cfg.mirrors primesc același film. Urmărește stările, pauza,
  // reluarea, derularea, „Sincronizează acum” și scoaterea unui dispozitiv.
  async function mirror() {
    const view = async () => (await invoke('init')).mirrors.map((m) => `${m.name}: ${m.state}${m.drift != null ? ' decalaj ' + m.drift + ' s' : ''}${m.error ? ' EROARE ' + m.error : ''}`).join(' | ');
    const pos = async () => { const st = await status().catch(() => null); return st ? `${st.playerState} ${(st.currentTime || 0).toFixed(1)}` : '-'; };
    const ids = (cfg.mirrors || []).map((n) => {
      const d = discovery.list().find((x) => x.name === n);
      if (!d) throw new Error('dispozitivul însoțitor lipsește: ' + n);
      return d.id;
    });
    const toggleAll = async () => { for (const id of ids) await invoke('mirror:toggle', { deviceId: id, on: true }); };
    const dev = discovery.list().find((x) => x.name === cfg.device);
    // cfg.late: dispozitivul însoțitor se bifează abia când filmul rulează deja
    if (!cfg.late) await toggleAll();
    await play({ index: 0, deviceId: dev.id, startAt: cfg.startAt || 0 });
    out('principal pornit:', await pos(), '| simultan:', await view());
    const watch = async (label, n) => { for (let i = 0; i < n; i++) { await sleep(3000); out(label, '| principal', await pos(), '|', await view()); } };
    if (cfg.late) { await sleep(8000); out('>> bifez dispozitivul însoțitor cât rulează filmul'); await toggleAll(); }
    await watch('rulează', 6);
    out('>> pauză'); await invoke('control', { action: 'pause' }); await watch('pauză', 2);
    out('>> reluare'); await invoke('control', { action: 'play' }); await watch('reluat', 3);
    out('>> derulare la 120 s'); await invoke('control', { action: 'seek', value: 120 }); await watch('după derulare', 5);
    out('>> Sincronizează acum'); await invoke('mirror:sync'); await watch('după sincronizare', 3);
    if (cfg.files && cfg.files.length > 1) { out('>> următorul film'); await invoke('control', { action: 'next' }); await watch('film nou', 5); }
    if (ids.length) { out('>> scot primul dispozitiv însoțitor'); await invoke('mirror:toggle', { deviceId: ids[0], on: false }); await watch('după scoatere', 2); }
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
      await ({ surround, library: libraryFlow, switching, torrent, mirror }[cfg.scenario] || basic)(dev);
    } finally {
      // setările utilizatorului rămân cum erau
      if (cfg.settings) await invoke('settings:set', Object.fromEntries(Object.keys(cfg.settings).map((k) => [k, before[k]])));
    }
    await invoke('control', { action: 'stop' });
    out('oprit');
  })().catch((e) => out('EȘEC', e && e.stack || e)).finally(() => setTimeout(() => app.quit(), 1500));
};
