// Argumentele cu care e pornit Trully (a doua pornire, „Deschide cu Trully”, linkuri magnet).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launchArgs, torrentArgs, fileArgs, relaunchArgs, saveHandoff, takeHandoff } = require('../src/launch-args');

const MAGNET = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Film';
const existing = new Set(['C:\\Filme\\Film (2020).mkv', 'C:\\Descarcari\\serial.torrent']);
const exists = (p) => existing.has(p);
const argv = ['C:\\Program Files\\Trully\\Trully.exe', MAGNET, 'C:\\Filme\\Film (2020).mkv', 'C:\\Descarcari\\serial.torrent', '--flag-de-la-sistem', 'C:\\lipsa.mkv'];

test('în aplicația instalată primul argument e programul; în dezvoltare, și calea aplicației', () => {
  assert.deepStrictEqual(launchArgs(['Trully.exe', 'a'], true), ['a']);
  assert.deepStrictEqual(launchArgs(['electron.exe', '.', 'a'], false), ['a']);
});

test('torrentele: linkurile magnet și fișierele .torrent care există', () => {
  assert.deepStrictEqual(torrentArgs(argv, true, exists), [MAGNET, 'C:\\Descarcari\\serial.torrent']);
});

test('filmele: fișierele care există, fără .torrent', () => {
  assert.deepStrictEqual(fileArgs(argv, true, exists), ['C:\\Filme\\Film (2020).mkv']);
});

test('a doua pornire cât Trully se închide: repornirea primește și linkul magnet, nu doar filmele', () => {
  const again = relaunchArgs(argv, true, exists);
  assert.ok(again.includes(MAGNET), 'linkul magnet se pierdea');
  assert.ok(again.includes('C:\\Descarcari\\serial.torrent'));
  assert.ok(again.includes('C:\\Filme\\Film (2020).mkv'));
  // la repornire, aceleași argumente sunt citite din nou ca la orice pornire
  const restarted = ['C:\\Program Files\\Trully\\Trully.exe', ...again];
  assert.deepStrictEqual(torrentArgs(restarted, true, exists), [MAGNET, 'C:\\Descarcari\\serial.torrent']);
  assert.deepStrictEqual(fileArgs(restarted, true, exists), ['C:\\Filme\\Film (2020).mkv']);
});

// Pe Windows, app.relaunch nu repornește aplicația dacă după un link magnet mai vine vreun argument
// (alt link, un film, un .torrent); verificat cu Electron 45. De aceea ce trebuie deschis după repornire
// trece printr-un fișier, nu prin argumente.
const MAGNET2 = 'magnet:?xt=urn:btih:fedcba9876543210fedcba9876543210fedcba98&dn=Alt%20film&tr=udp://t.example:80';
const handoffFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trully-handoff-')), 'deschide-dupa-repornire.json');

test('ce vine cât Trully se închide trece prin fișier, întreg și în ordine (oricâte linkuri)', () => {
  const file = handoffFile();
  const items = [MAGNET, 'C:\\Filme\\Film (2020).mkv', MAGNET2, 'C:\\Descarcari\\serial.torrent'];
  saveHandoff(file, items);
  assert.deepStrictEqual(takeHandoff(file), items);
  assert.strictEqual(fs.existsSync(file), false, 'citit o singură dată');
  assert.deepStrictEqual(takeHandoff(file), []);
});

test('un fișier vechi (repornirea n-a mai avut loc) sau stricat e ignorat și șters', () => {
  const file = handoffFile();
  saveHandoff(file, [MAGNET], Date.now() - 10 * 60 * 1000);
  assert.deepStrictEqual(takeHandoff(file), []);
  assert.strictEqual(fs.existsSync(file), false);
  fs.writeFileSync(file, '{nu e json');
  assert.deepStrictEqual(takeHandoff(file), []);
  assert.strictEqual(fs.existsSync(file), false);
});

test('doar texte: altceva din fișier e lăsat deoparte', () => {
  const file = handoffFile();
  fs.writeFileSync(file, JSON.stringify({ at: Date.now(), items: [MAGNET, 42, null, { x: 1 }, 'C:\\a.mkv'] }));
  assert.deepStrictEqual(takeHandoff(file), [MAGNET, 'C:\\a.mkv']);
});
