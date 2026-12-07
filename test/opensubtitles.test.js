// OpenSubtitles: ordinea rezultatelor urmează limbile alese de utilizator.
const test = require('node:test');
const assert = require('node:assert');
const { OpenSubtitles } = require('../src/opensubtitles');

const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });

test('limbile cu regiune (pt-BR) se potrivesc cu cele scrise mic în Setări; limba preferată rămâne prima', async () => {
  const settings = { osApiKey: 'cheie', subLanguages: 'ro,pt-br' };
  const os = new OpenSubtitles({ settings, setSettings() {} }, { encrypt: (s) => s, decrypt: (s) => s }, '1');
  const item = (id, language, downloads) => ({ attributes: { language, download_count: downloads, files: [{ file_id: id, file_name: id + '.srt' }] } });
  global.fetch = async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ data: [item(1, 'pt-BR', 900), item(2, 'ro', 10), item(3, 'en', 5000), item(4, 'pt-BR', 50)] }),
  });
  const { items } = await os.search({ query: 'Film' });
  assert.deepStrictEqual(items.map((x) => x.language), ['ro', 'pt-BR', 'pt-BR', 'en']);
});
