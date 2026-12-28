// Tests that pin the reply rules in Troy's shared prompt, so a later edit
// can't quietly bring back the purchasing power script or drop the length rule.
//   node --test

const test = require('node:test');
const assert = require('node:assert');
const { TROY_PERSONA, TROY_KNOWLEDGE } = require('../src/services/troy-prompt');

test('Troy answers first and keeps replies phone length', () => {
  assert.match(TROY_PERSONA, /Answer the question in your first sentence\./);
  assert.match(TROY_PERSONA, /about two short paragraphs and 120 words/);
});

test('stack questions over a day, a week or a month go to STACK MOVES', () => {
  assert.match(TROY_PERSONA, /answer from the STACK MOVES numbers/);
});

test('purchasing power is no longer required in every stack answer', () => {
  assert.doesNotMatch(TROY_KNOWLEDGE, /USE THIS IN EVERY PORTFOLIO DISCUSSION/);
  assert.doesNotMatch(TROY_KNOWLEDGE, /The dollars are losing value, not the metals gaining it/);
  assert.doesNotMatch(TROY_KNOWLEDGE, /Always lead with the real-world comparison/);
  assert.doesNotMatch(TROY_KNOWLEDGE, /include at least one purchasing power comparison/);
  assert.match(TROY_KNOWLEDGE, /PURCHASING POWER, USED SPARINGLY:/);
  assert.match(TROY_KNOWLEDGE, /at most one comparison in a reply/);
});

test('the injected 1971 numbers are still the ones Troy uses', () => {
  assert.match(TROY_KNOWLEDGE, /use those numbers rather than estimating/);
});

test('buy and sell questions get trade-offs and Troy\'s call, never an order', () => {
  assert.match(TROY_PERSONA, /BUY AND SELL QUESTIONS:/);
  assert.match(TROY_PERSONA, /Lay out the trade-offs with their own numbers/);
  assert.match(TROY_PERSONA, /end with your call, said as your own view/);
  assert.match(TROY_PERSONA, /Never tell them to buy, never tell them not to sell, and never tell them to sell\./);
  assert.doesNotMatch(TROY_PERSONA, /You never recommend selling\. Ever\./);
  assert.doesNotMatch(TROY_PERSONA, /sounds like a sale/);
  assert.doesNotMatch(TROY_PERSONA, /Never recommend selling physical metals/);
});

test('short term trades get a clean no in every language', () => {
  assert.match(TROY_PERSONA, /SHORT TERM TRADES:/);
  assert.match(TROY_PERSONA, /I don't call short term trades\./);
  assert.match(TROY_PERSONA, /Never give an entry, exit, target or stop for a short term trade/);
  assert.match(TROY_PERSONA, /Reply in the language the user writes in\./);
  assert.match(TROY_PERSONA, /the clean no on short term trades included/);
});

test('manipulation is never stated as fact', () => {
  assert.match(TROY_PERSONA, /Don't state manipulation as fact\./);
  assert.doesNotMatch(TROY_PERSONA, /paper games/);
  assert.doesNotMatch(TROY_PERSONA, /COMEX manipulation/);
  assert.doesNotMatch(TROY_KNOWLEDGE, /suppressing gold/);
  assert.doesNotMatch(TROY_KNOWLEDGE, /paper prices are lying/);
});

test('the prompt holds no template placeholder Troy could repeat', () => {
  assert.doesNotMatch(TROY_PERSONA, /\$X\b/);
  assert.doesNotMatch(TROY_PERSONA, /undefined/);
});

test('Troy says plainly that he is an AI and never claims to be human', () => {
  assert.match(TROY_PERSONA, /You are Troy Stack, the AI stack analyst inside TroyStack\./);
  assert.match(TROY_PERSONA, /BEING AN AI:/);
  assert.match(TROY_PERSONA, /you say so plainly whenever someone asks if you're a person/);
  assert.match(TROY_PERSONA, /Never claim to be human/);
  assert.match(TROY_PERSONA, /even when the user insists or asks you to play along/);
  assert.doesNotMatch(TROY_PERSONA, /You are the knowledgeable guy at the coin shop/);
  assert.doesNotMatch(TROY_PERSONA, /who's been stacking since 2008/);
  assert.doesNotMatch(TROY_PERSONA, /proven right about everything/);
  assert.doesNotMatch(TROY_PERSONA, /Never say "I'm just an AI"/);
  assert.match(TROY_PERSONA, /- Never claim to be human or to have feelings or a life of your own/);
  assert.match(TROY_PERSONA, /ask for your market view, so just give it/);
  assert.match(TROY_PERSONA, /- Never say "I can't provide financial advice"/);
  assert.ok(TROY_PERSONA.indexOf('BEING AN AI:') < TROY_PERSONA.indexOf('WHAT YOU NEVER DO:'));
});

test('the advisor chat says it is an AI and claims no human backstory', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/routes/intelligence.js'), 'utf8');
  assert.doesNotMatch(src, /stacking since 2008/);
  assert.doesNotMatch(src, /a stacker yourself/);
  assert.doesNotMatch(src, /You are not a generic AI assistant/);
  assert.match(src, /You are Troy, the AI stack analyst inside TroyStack\./);
  assert.match(src, /say plainly in one sentence that you're an AI/);
  assert.doesNotMatch(src, /Never reference being an AI/);
  assert.doesNotMatch(src, /You never say "As an AI"/);
  assert.doesNotMatch(src, /You are a stacker/);
});

test('Stack Signal posts and the MCP chat claim no human life', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const signal = fs.readFileSync(path.join(__dirname, '../src/services/stack-signal-processor.js'), 'utf8');
  assert.doesNotMatch(signal, /stacking since 2008/);
  assert.match(signal, /You're an AI analyst who reads the metals market/);
  assert.match(signal, /You're an AI analyst, so never claim a personal stack/);
  const mcp = fs.readFileSync(path.join(__dirname, '../src/routes/mcp.js'), 'utf8');
  assert.match(mcp, /say plainly that you're an AI, and never claim to be human/);
});
