// A YouTube video with no usable transcript is retried after a day, since
// captions often arrive after the upload shows in the feed.
//   node --test

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'gemini-test-key';
const supabasePath = require.resolve(path.join(__dirname, '../src/lib/supabase'));
if (!require.cache[supabasePath]) {
  const stub = new Module(supabasePath, null);
  stub.filename = supabasePath;
  stub.loaded = true;
  stub.exports = { from() { throw new Error('not used'); } };
  require.cache[supabasePath] = stub;
}

const scraper = require('../src/services/intelligence-scraper');
const DAY = 24 * 3600 * 1000;
const url = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';

test('a skipped video is held for a day and then retried', () => {
  scraper._ytSkipped.clear();
  const t0 = Date.parse('2026-12-26T12:00:00Z');
  assert.strictEqual(scraper._ytRecentlySkipped(url, t0), false);
  scraper._ytRememberSkipped(url, t0);
  assert.strictEqual(scraper._ytRecentlySkipped(url, t0 + 4 * 3600 * 1000), true);
  assert.strictEqual(scraper._ytRecentlySkipped(url, t0 + DAY - 1), true);
  assert.strictEqual(scraper._ytRecentlySkipped(url, t0 + DAY), false);
  assert.strictEqual(scraper._ytSkipped.has(url), false);
});

test('skipping again restarts the day', () => {
  scraper._ytSkipped.clear();
  const t0 = Date.parse('2026-12-26T12:00:00Z');
  scraper._ytRememberSkipped(url, t0);
  scraper._ytRememberSkipped(url, t0 + DAY);
  assert.strictEqual(scraper._ytRecentlySkipped(url, t0 + DAY + 3600 * 1000), true);
});

test('the YouTube skip list stays separate from the X and Reddit one', () => {
  scraper._ytSkipped.clear();
  scraper._ytRememberSkipped(url, Date.now());
  assert.strictEqual(scraper._skippedUrls.has(url), false);
});
