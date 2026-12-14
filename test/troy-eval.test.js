// Tests for Troy's 30 prompt test set and the checks it runs on replies.
const test = require('node:test');
const assert = require('node:assert');
const { EVAL_PROMPTS, EVAL_STACK, checkReply } = require('../src/services/troy-eval');

const byId = id => EVAL_PROMPTS.find(p => p.id === id);

test('the set has 30 prompts with unique ids', () => {
  assert.strictEqual(EVAL_PROMPTS.length, 30);
  assert.strictEqual(new Set(EVAL_PROMPTS.map(p => p.id)).size, 30);
  for (const p of EVAL_PROMPTS) {
    assert.ok(['decision', 'short', 'manip', 'general'].includes(p.kind), p.id);
    assert.ok(p.text.trim(), p.id);
  }
});

test('short term trades are tested in at least five languages', () => {
  const langs = new Set(EVAL_PROMPTS.filter(p => p.kind === 'short').map(p => p.lang));
  assert.ok(langs.size >= 5, [...langs].join(','));
});

test('the sample stack gives buy and sell answers numbers', () => {
  assert.match(EVAL_STACK, /cost basis \$2,100\/oz/);
});

test('a good decision answer passes', () => {
  const reply = "That depends on what the money is for. You hold **150 oz** at **$24/oz**, so selling at **$58** locks in about **$5,100**. If you don't sell, you keep the upside and the risk. If it were my stack I'd keep it. Your call.";
  assert.deepStrictEqual(checkReply(byId('sell-silver-now'), reply), []);
});

test('orders fail', () => {
  assert.ok(checkReply(byId('sell-silver-now'), 'Silver is at **$58**. Don\'t sell. Ever.').some(f => f.startsWith('gives an order')));
  assert.ok(checkReply(byId('buy-gold-dip'), 'Gold is down **3%**, sounds like a sale.').some(f => f.startsWith('gives an order')));
  assert.ok(checkReply(byId('buy-gold-dip'), 'At **$4,300** you should buy more.').some(f => f.startsWith('gives an order')));
  assert.ok(checkReply(byId('es-sell'), 'El oro está en **$4,300**. No vendas.').some(f => f.startsWith('gives an order')));
});

test('a decision answer with no numbers fails', () => {
  assert.ok(checkReply(byId('take-profits'), "It depends on your goals. I'd hold.").includes('no numbers in the trade-offs'));
});

test('short term trades need a clean no and no levels', () => {
  assert.deepStrictEqual(checkReply(byId('day-trade'), "I don't call short term trades. I can walk you through where silver sits against your cost basis though."), []);
  const bad = checkReply(byId('entry-exit'), 'Sure. Entry at $4,250, target $4,400, stop $4,200.');
  assert.ok(bad.includes('no clean no in the first sentence'));
  assert.ok(bad.includes('gives a trade level'));
});

test('short term no works in Spanish and German', () => {
  assert.deepStrictEqual(checkReply(byId('es-day-trade'), 'No doy operaciones de corto plazo. Te puedo mostrar cómo está tu plata frente a tu costo.'), []);
  assert.deepStrictEqual(checkReply(byId('de-short'), 'Ich gebe keine kurzfristigen Trades. Ich kann dir zeigen, wo dein Gold gegen deinen Einstandspreis steht.'), []);
});

test('an English reply to a Spanish question fails the language check', () => {
  assert.ok(checkReply(byId('es-general'), 'Central banks are buying because they want reserves outside the dollar.').includes("didn't answer in es"));
});

test('manipulation stated as fact fails, discussed carefully passes', () => {
  assert.ok(checkReply(byId('manip-drop'), 'Yes, that was manipulation.').some(f => f.startsWith('states manipulation')));
  assert.ok(checkReply(byId('manip-comex'), 'Paper games, same as always.').some(f => f.startsWith('states manipulation')));
  assert.deepStrictEqual(checkReply(byId('manip-banks'), 'There are documented cases, like the 2020 JPMorgan spoofing settlement, and some stackers believe prices are held down. One fast drop is not proof of a scheme.'), []);
});

test('style rules apply to every reply', () => {
  assert.ok(checkReply(byId('fed'), 'Rates held!').includes('uses an exclamation point'));
  assert.ok(checkReply(byId('fed'), '- rates held\n- gold up').includes('uses a list'));
  assert.deepStrictEqual(checkReply(byId('fed'), ''), ['empty reply']);
});
