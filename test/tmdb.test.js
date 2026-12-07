// TMDB: o problemă de rețea nu se ține minte ca „nu există”; memoria de pe disc nu se pierde.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Tmdb } = require('../src/tmdb');

const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });

function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-tmdb-'));
  return { dir, t: new Tmdb({ dir, getKey: () => 'k'.repeat(32), getLanguage: () => 'ro' }) };
}
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

test('fără internet, sezonul nu e ținut minte ca „fără episoade” (se cere din nou)', async () => {
  const { t } = make();
  global.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(t.season(1399, 1));
  assert.strictEqual(t.needsSeason(1399, 1), true);
  global.fetch = async () => json(500, {});
  await assert.rejects(t.season(1399, 1));
  assert.strictEqual(t.needsSeason(1399, 1), true, 'nici la o eroare a serverului');
});

test('un sezon care chiar nu există (404) e ținut minte, ca să nu-l cerem mereu', async () => {
  const { t } = make();
  global.fetch = async () => json(404, {});
  const s = await t.season(1399, 99);
  assert.deepStrictEqual(Object.keys(s), ['at']);
  assert.strictEqual(t.needsSeason(1399, 99), false);
});

test('sezonul găsit are episoadele', async () => {
  const { t } = make();
  global.fetch = async () => json(200, { id: 7, episodes: [{ episode_number: 1, name: 'Început' }] });
  const s = await t.season(1399, 1);
  assert.strictEqual(s.episodes[1].title, 'Început');
});

test('alegerea „Nu e filmul ăsta” ajunge pe disc la ieșire, chiar făcută cu o clipă înainte', async () => {
  const { dir, t } = make();
  global.fetch = async () => json(200, { id: 603, title: 'The Matrix', release_date: '1999-03-31', genres: [] });
  await t.choose('movie', 'Matrix', 1999, 603);
  t.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'tmdb.json'), 'utf8'));
  assert.strictEqual(saved.overrides['movie|matrix|1999'], 603);
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'fără fișiere temporare rămase');
  const again = new Tmdb({ dir, getKey: () => 'k', getLanguage: () => 'ro' });
  assert.strictEqual(again.cachedMovie('Matrix', 1999).id, 603);
});
