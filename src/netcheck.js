// „Nu-mi apare televizorul”: verifică rețeaua calculatorului și ce răspunde în ea, apoi spune pe înțeles ce e
// de făcut. gather() adună faptele (rețea, căutare SSDP generală); analyze() e doar logică, testată separat.
const dgram = require('dgram');
const os = require('os');
const { tr } = require('./renderer/i18n');
const { searchMessage, SSDP_ADDR, SSDP_PORT } = require('./dlna');

// adaptoare de VPN și rețele virtuale: televizoarele nu se văd prin ele, iar căutarea poate pleca pe ele
const VPN = /(^|[^a-z])(tun|tap|wg|utun|ppp|ipsec)\d*|vpn|wireguard|tailscale|zerotier|openvpn|nordlynx|proton|mullvad|expressvpn|surfshark|forti|cisco|anyconnect|globalprotect/i;
const VIRTUAL = /vethernet|hyper-v|virtualbox|vmware|vboxnet|docker|wsl|bridge100|llw|awdl/i;
// cine pare televizor după antetul SERVER / USN / numele din descriere
const TV_LIKE = /samsung|\[tv\]|tizen|lg ?electronics|webos|sony|bravia|philips|panasonic|viera|hisense|tcl|vidaa|sharp|toshiba|grundig|vestel|roku|fire ?tv|android ?tv|google ?tv/i;
const SAMSUNG = /samsung|\[tv\]|tizen/i;
const LG = /lg ?electronics|webos/i;

function networkFacts(nics = os.networkInterfaces()) {
  const list = [];
  for (const [name, addrs] of Object.entries(nics)) {
    for (const a of addrs || []) {
      if (!a || a.family !== 'IPv4' || a.internal) continue;
      list.push({ name, address: a.address, netmask: a.netmask, linkLocal: a.address.startsWith('169.254.'),
        vpn: VPN.test(name), virtual: VIRTUAL.test(name) });
    }
  }
  return list;
}

// Caută orice dispozitiv UPnP din rețea (ssdp:all), timp de `ms`. Pentru cele care par televizoare,
// citește numele din descriere. Întoarce [{ address, server, usn, st, name }].
function ssdpAll(addresses, ms = 3000) {
  const found = new Map();
  const sockets = [];
  const msg = searchMessage('ssdp:all');
  for (const addr of addresses) {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('error', () => { try { s.close(); } catch (_) {} });
    s.on('message', (m, r) => {
      const text = m.toString();
      const head = (k) => { const x = new RegExp(`^${k}:\\s*(.*)$`, 'im').exec(text); return x ? x[1].trim() : ''; };
      const prev = found.get(r.address) || { address: r.address, server: '', usn: '', st: [], location: '' };
      prev.server = prev.server || head('SERVER');
      prev.usn = prev.usn || head('USN');
      prev.location = prev.location || head('LOCATION');
      const st = head('ST');
      if (st && !prev.st.includes(st)) prev.st.push(st);
      found.set(r.address, prev);
    });
    s.bind(0, addr, () => {
      for (const wait of [0, 800]) setTimeout(() => { try { s.send(msg, SSDP_PORT, SSDP_ADDR); } catch (_) {} }, wait);
    });
    sockets.push(s);
  }
  return new Promise((resolve) => setTimeout(async () => {
    for (const s of sockets) try { s.close(); } catch (_) {}
    const all = [...found.values()];
    // numele, doar pentru ce pare televizor (cel mult 6 cereri, scurte)
    await Promise.all(all.filter((d) => TV_LIKE.test(`${d.server} ${d.usn}`) || d.st.some((x) => /MediaRenderer|dial|RemoteControl/i.test(x))).slice(0, 6).map(async (d) => {
      try {
        const u = new URL(d.location);
        if (u.hostname !== d.address) return;
        const res = await fetch(u, { signal: AbortSignal.timeout(2000) });
        const xml = (await res.text()).slice(0, 256 * 1024);
        const name = /<friendlyName>([^<]*)<\/friendlyName>/i.exec(xml);
        const maker = /<manufacturer>([^<]*)<\/manufacturer>/i.exec(xml);
        d.name = name ? name[1].trim() : '';
        d.maker = maker ? maker[1].trim() : '';
      } catch (_) {}
    }));
    resolve(all);
  }, ms));
}

async function gather({ devices = [], platform = process.platform, nics, searchMs = 3000 } = {}) {
  const net = networkFacts(nics);
  const usable = net.filter((n) => !n.linkLocal).map((n) => n.address);
  const responders = usable.length ? await ssdpAll(usable, searchMs) : [];
  return { platform, net, responders, devices };
}

// Faptele -> verificări { state: ok | warn | bad, title, text } și un verdict de o propoziție.
function analyze({ platform, net, responders, devices }) {
  const checks = [];
  const add = (state, title, text = '') => checks.push({ state, title, text });
  const real = net.filter((n) => !n.linkLocal);
  const tvs = devices.filter((d) => !d.local && !d.native && !d.sleeping);
  const cast = tvs.filter((d) => !d.dlna && !d.trullyTv && !d.group);
  const dlna = tvs.filter((d) => d.dlna);
  const tvApp = tvs.filter((d) => d.trullyTv);
  const known = new Set(tvs.map((d) => d.address));

  // 1. rețeaua calculatorului
  if (!real.length) {
    add('bad', tr("Calculatorul nu e conectat la o rețea"),
      net.length ? tr("Are doar o adresă 169.254.x.x: routerul nu i-a dat adresă. Repornește Wi-Fi-ul sau routerul.") : tr("Conectează-l la Wi-Fi sau la cablu, în aceeași rețea cu televizorul."));
  } else {
    const main = real.filter((n) => !n.vpn && !n.virtual);
    add(main.length ? 'ok' : 'warn', tr("Rețeaua calculatorului"),
      main.length ? main.map((n) => `${n.name}: ${n.address}`).join(', ') : tr("Doar adaptoare virtuale sau VPN. Conectează calculatorul la rețeaua de acasă."));
  }
  // 2. VPN și adaptoare virtuale
  const vpn = real.filter((n) => n.vpn);
  if (vpn.length) {
    add('warn', tr("Un VPN e pornit ({})", vpn.map((n) => n.name).join(', ')),
      tr("Prin VPN televizoarele de acasă nu se văd. Oprește VPN-ul (sau permite „rețeaua locală” în setările lui) și caută din nou."));
  }
  const virt = real.filter((n) => n.virtual);
  if (virt.length && !vpn.length) add('ok', tr("Adaptoare virtuale: {}", virt.map((n) => n.name).join(', ')), tr("Trully caută pe toate adaptoarele, deci nu încurcă."));

  // 3. răspunde ceva în rețea?
  if (real.length && !responders.length) {
    add('bad', tr("Nimic din rețea nu a răspuns la căutare"), platform === 'darwin'
      ? tr("Pe Mac: System Settings → Privacy & Security → Local Network, și pornește Trully. Apoi repornește Trully.")
      : platform === 'win32'
        ? tr("Pe Windows: rețeaua Wi-Fi trebuie să fie „Privată”, nu „Publică” (Setări → Rețea și internet → Wi-Fi → proprietăți). Apoi Setări → Paravan de protecție → Permite o aplicație: Trully bifat la Privat.")
        : tr("Firewall-ul calculatorului sau routerul blochează căutarea în rețea (multicast)."));
  } else if (responders.length) {
    add('ok', tr("Rețeaua răspunde: {} dispozitive", responders.length));
  }

  // 4. ce televizoare avem
  if (tvs.length) {
    const parts = [];
    if (cast.length) parts.push(tr("Chromecast / Google TV: {}", cast.map((d) => d.name).join(', ')));
    if (dlna.length) parts.push(tr("DLNA: {}", dlna.map((d) => d.name).join(', ')));
    if (tvApp.length) parts.push(tr("aplicația Trully: {}", tvApp.map((d) => d.name).join(', ')));
    add('ok', tr("Televizoare găsite"), parts.join(' · '));
  } else if (real.length) {
    add('warn', tr("Niciun televizor găsit încă"), tr("Televizorul trebuie să fie pornit (nu în standby) și în aceeași rețea. Unele routere au rețele separate pe 2,4 GHz și 5 GHz sau o rețea pentru oaspeți: dispozitivele dintre ele nu se văd."));
  }

  // 5. televizoare care răspund, dar nu primesc filme
  const strays = responders.filter((r) => !known.has(r.address) && TV_LIKE.test(`${r.server} ${r.usn} ${r.name || ''} ${r.maker || ''}`));
  for (const r of strays) {
    const who = r.name || r.address;
    const id = `${r.server} ${r.usn} ${r.name || ''} ${r.maker || ''}`;
    const hint = SAMSUNG.test(id)
      ? tr("Samsung nu are Chromecast; Trully îl folosește prin DLNA. Pe televizor: Setări → General → Manager dispozitive externe → Manager conectare dispozitiv: „Notificare acces” pornită, iar în „Listă dispozitive” calculatorul să nu fie blocat. Apoi alege-l din nou și acceptă cererea de pe ecran.")
      : LG.test(id)
        ? tr("Pe LG: Setări → General → Dispozitive → Setări TV externe sau „Partajare ecran”: pornește partajarea, apoi caută din nou.")
        : tr("Pornește pe televizor partajarea media (DLNA / „Screen share”) sau Chromecast, apoi caută din nou.");
    add('warn', tr("{} răspunde în rețea, dar nu primește filme", who), tr("Adresa {}. ", r.address) + hint);
  }

  // 6. ținute minte din altă rețea
  const away = devices.filter((d) => d.sleeping && d.otherNetwork);
  if (away.length) add('ok', tr("Ținute minte din altă rețea: {}", away.map((d) => d.name).join(', ')), tr("Nu sunt în rețeaua de acum. Le poți scoate din listă cu ×."));

  const first = checks.find((c) => c.state === 'bad') || checks.find((c) => c.state === 'warn');
  const verdict = first ? first.title : tr("Totul pare în regulă. Dacă televizorul tot lipsește, adaugă-l după IP (îl găsești în meniul de rețea al televizorului).");
  return { verdict, ok: !first, checks };
}

module.exports = { gather, analyze, networkFacts, VPN, TV_LIKE };
