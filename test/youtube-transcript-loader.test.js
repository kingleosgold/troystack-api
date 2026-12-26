// The YouTube scraper failed every 4 hours because youtube-transcript 1.3.0
// can't be imported from its package root. These tests load the real
// package and check the fallback order.
//   node --test

const test = require('node:test');
const assert = require('node:assert');

const { loadYoutubeTranscript, ESM_PATH } = require('../src/services/youtube-transcript-loader');

test('the installed package loads and exposes fetchTranscript', async () => {
  const YoutubeTranscript = await loadYoutubeTranscript();
  assert.strictEqual(typeof YoutubeTranscript.fetchTranscript, 'function');
});

test('the scraper no longer imports the package root directly', () => {
  const src = require('fs').readFileSync(require.resolve('../src/services/intelligence-scraper.js'), 'utf8');
  assert.ok(!src.includes("import('youtube-transcript')"));
  assert.ok(src.includes('loadYoutubeTranscript()'));
});

test('falls back to the package root when the ESM path is gone', async () => {
  const seen = [];
  const fake = { YoutubeTranscript: { fetchTranscript: async () => [] } };
  const got = await loadYoutubeTranscript(async (spec) => {
    seen.push(spec);
    if (spec === ESM_PATH) throw new Error('Cannot find module');
    return fake;
  });
  assert.deepStrictEqual(seen, [ESM_PATH, 'youtube-transcript']);
  assert.strictEqual(got, fake.YoutubeTranscript);
});

test('names both failures when neither path loads', async () => {
  await assert.rejects(
    loadYoutubeTranscript(async (spec) => { throw new Error(`no ${spec}`); }),
    (err) => err.message.includes(`no ${ESM_PATH}`) && err.message.includes('no youtube-transcript'),
  );
});

test('rejects a module without fetchTranscript', async () => {
  await assert.rejects(
    loadYoutubeTranscript(async () => ({ YoutubeTranscript: {} })),
    /without YoutubeTranscript\.fetchTranscript/,
  );
});
