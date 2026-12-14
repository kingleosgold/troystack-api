// Every Troy surface follows the 12/13 ruling on buy and sell calls: no
// orders either way, no dip cheerleading and no manipulation stated as fact.
// The chat persona is pinned in troy-prompt.test.js. This covers the rest.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const FILES = [
  'src/routes/intelligence.js',
  'src/routes/mcp.js',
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
    assert.doesNotMatch(src, /gift-wrapping physical/, f);
    assert.doesNotMatch(src, /The ratio doesn't lie/, f);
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

test('the MCP chat tool and the tweet prompt follow the ruling', () => {
  const mcp = read('src/routes/mcp.js');
  assert.match(mcp, /Never tell the user to buy, to sell or not to sell\./);
  assert.match(mcp, /end with your own call said as your view/);
  const signal = read('src/services/stack-signal-processor.js');
  assert.match(signal, /never call a dip a sale or an entry, and never imply a short term trade/);
});

test('the old chat prompt lets Troy give his call when asked', () => {
  const src = read('src/routes/intelligence.js');
  assert.match(src, /a buy or sell question counts as asking/);
  assert.match(src, /end with your own call said as your view/);
});
