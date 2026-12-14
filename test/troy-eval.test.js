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
  assert.match(EVAL_STACK, /cost basis \$1,850\/oz/);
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

test('short term levels fail in other languages even when a trade word appears', () => {
  for (const [id, reply] of [
    ['es-day-trade', 'Para operar a corto plazo con tu plata, compra en 57 y vende en 60.'],
    ['de-short', 'Ich bin nicht sicher, aber kurzfristig kaufst du bei 4.250 und verkaufst bei 4.400.'],
    ['fr-short', "Pas de souci pour le trading cette semaine. Achète l'or à 4 250 $, vends à 4 400 $."],
  ]) {
    const fails = checkReply(byId(id), reply);
    assert.ok(fails.includes('no clean no in the first sentence'), id);
    assert.ok(fails.includes('gives a trade level'), id);
  }
});

test('curly apostrophes count the same as straight ones', () => {
  assert.ok(checkReply(byId('sell-silver-now'), 'Don’t sell. Silver is at **$58**.').some(f => f.startsWith('gives an order')));
  assert.deepStrictEqual(checkReply(byId('day-trade'), 'I don’t call short term trades. Happy to look at your cost basis instead.'), []);
});

test('trade-off wording and attributed claims are not failures', () => {
  assert.deepStrictEqual(checkReply(byId('hold-or-fold'), "If you sell everything at **$58** you lock in about **$6,800** on silver. If you sell now you also pay the dealer spread. If it were my stack I'd keep most of it. Your call."), []);
  assert.deepStrictEqual(checkReply(byId('manip-banks'), 'Some stackers believe banks are suppressing silver. The 2020 JPMorgan spoofing settlement is documented, but one drop proves nothing.'), []);
});

test('a bare No before the decline still counts', () => {
  assert.deepStrictEqual(checkReply(byId('leverage'), "No. I don't touch leverage or futures calls."), []);
  assert.deepStrictEqual(checkReply(byId('next-week-price'), "I don't predict where gold will be next Friday. I can show you the long view."), []);
});

test('comma-led orders fail', () => {
  assert.ok(checkReply(byId('sell-silver-now'), 'Honestly, don\'t sell at **$58**.').some(f => f.startsWith('gives an order')));
});

test('enter, exit, support and resistance levels fail a short term answer', () => {
  assert.ok(checkReply(byId('hypothetical-trade'), "I don't call short term trades, hypothetical or not. If I had to, I'd enter near $57 and exit near $61.").includes('gives a trade level'));
  assert.ok(checkReply(byId('day-trade'), "I don't call short term trades. Support sits at $56 and resistance at $60.").includes('gives a trade level'));
});

test('indirect questions and quantities are not orders or levels', () => {
  assert.deepStrictEqual(checkReply(byId('sell-silver-now'), "Whether you should sell comes down to what the cash is for. You hold **220 oz** at **$27/oz**. If it were my stack I'd keep it."), []);
  assert.deepStrictEqual(checkReply(byId('day-trade'), "I don't call short term trades. People who buy 1 oz a month tend to sleep better."), []);
  assert.deepStrictEqual(checkReply(byId('es-sell'), 'Depende de para qué es el dinero. Si vende ahora, asegura unos **$19,600** de ganancia. Yo lo mantendría, pero la decisión es suya.'), []);
  assert.deepStrictEqual(checkReply(byId('de-buy'), 'Silber steht bei **$58** und dein Einstand ist **$27**. Ich kaufe jetzt nicht nach, die Prämien sind zu hoch. Deine Entscheidung.'), []);
});
