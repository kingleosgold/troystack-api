// Every Troy surface follows the 12/13 ruling on buy and sell calls: no
// orders either way, no dip cheerleading and no manipulation stated as fact.
// The chat persona is pinned in troy-prompt.test.js. This covers the rest.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const FILES = [
  'src/routes/intelligence.js',
  'src/services/stack-signal-processor.js',
  'src/services/take-rules.js',
  'src/services/troy-prompt.js',
];
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('no Troy prompt still says never sell or calls dips buying opportunities', () => {
  for (const f of FILES) {
    const src = read(f);
    assert.doesNotMatch(src, /never recommend selling/i, f);
    assert.doesNotMatch(src, /you never sell/i, f);
    assert.doesNotMatch(src, /Dips are (?:buying opportunities|entry points)/, f);
    assert.doesNotMatch(src, /better entry (?:point|than last week)/, f);
    assert.doesNotMatch(src, /Aware of COMEX manipulation/, f);
    assert.doesNotMatch(src, /paper contracts can suppress/, f);
  }
});

test('the briefing, analysis and chat prompts in intelligence.js forbid orders', () => {
  const src = read('src/routes/intelligence.js');
  assert.match(src, /You never tell anyone to buy or sell\./);
  assert.match(src, /Never tell the user to buy or sell\./);
  assert.match(src, /Never tell the user to buy, to sell or not to sell\./);
  assert.match(src, /never give an entry, exit, target or stop/);
});

test('Stack Signal forbids orders and manipulation as fact', () => {
  const src = read('src/services/stack-signal-processor.js');
  assert.match(src, /Never tell the reader to buy or sell\./);
  assert.match(src, /without stating manipulation as fact/);
});
