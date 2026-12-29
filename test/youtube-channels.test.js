// The YouTube channel list holds well formed, unique ids and none of the ten
// ids that answered 404 on the uploads feed through 12/28/2026, nor
// Promethean's, which turned to politics.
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

const { YOUTUBE_CHANNELS } = require('../src/services/intelligence-scraper');

const DEAD_IDS = [
  'UC7_8-CkHc3QUMqxIyolW9RA', 'UCQMFBO5aHwIBStCkEuAkPfg', 'UCa4LyQ-xDjzSEUOM3sMjUIA',
  'UCIjuLiLhfBIcGQHjxcFanzA', 'UCdKmOrjWOsLazeuxhPhaoQg', 'UCvteX8qNZS8GVFO31xrJhFw',
  'UC4dmpd-3NL2QBdglPQAZlQw', 'UCfO11d1J1M3o2MrFUGu0R_A', 'UCjdiy7b9T1gR9jfoYAmx0dg',
  'UChpzhUzHkpl_FvM0bUgiI_Q', 'UC7qUL2EsTHpNcgsz7woW9Iw',
];

test('every channel has a name and a well formed id', () => {
  assert.ok(YOUTUBE_CHANNELS.length > 0);
  for (const c of YOUTUBE_CHANNELS) {
    assert.ok(typeof c.name === 'string' && c.name.trim(), `name for ${c.id}`);
    assert.match(c.id, /^UC[A-Za-z0-9_-]{22}$/, c.name);
  }
});

test('channel ids and names are unique', () => {
  const ids = YOUTUBE_CHANNELS.map((c) => c.id);
  const names = YOUTUBE_CHANNELS.map((c) => c.name);
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.strictEqual(new Set(names).size, names.length);
});

test('none of the ids that answered 404 come back', () => {
  for (const c of YOUTUBE_CHANNELS) {
    assert.ok(!DEAD_IDS.includes(c.id), `${c.name} still uses a dead id`);
  }
});
