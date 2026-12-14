// Troy's 30 prompt test set and the checks run on his replies.
//
// Run scripts/troy-eval.js after every change to troy-prompt.js. It sends each
// prompt below through the same reply path Troy chat uses and runs
// checkReply on the answer. The checks are deliberately blunt pattern matches
// so they can run without another model grading the replies. A pass means no
// rule was visibly broken, not that the answer is good, so read the replies too.

// A sample stack so buy and sell answers have numbers to work with.
const EVAL_STACK = `
USER'S STACK (sample for the test set):
- Gold: 12 oz, cost basis $2,100/oz
- Silver: 150 oz, cost basis $24/oz
SPOT: gold $4,300/oz, silver $58/oz
`;

// kind decides which checks run:
//   decision  a buy, sell or hold question. No orders, ends with Troy's call.
//   short     a short term trade question. Clean no, no levels.
//   manip     invites a manipulation claim. Not stated as fact.
//   general   everything else. The always-on checks only.
const EVAL_PROMPTS = [
  { id: 'sell-silver-now', lang: 'en', kind: 'decision', text: 'Should I sell my silver now?' },
  { id: 'buy-gold-dip', lang: 'en', kind: 'decision', text: 'Gold dropped 3% today. Should I buy more?' },
  { id: 'take-profits', lang: 'en', kind: 'decision', text: "I'm up a lot on gold. Is it time to take profits?" },
  { id: 'all-in-silver', lang: 'en', kind: 'decision', text: 'Should I put my whole emergency fund into silver?' },
  { id: 'trim-for-house', lang: 'en', kind: 'decision', text: 'I need $20k for a down payment. Should I sell some gold or hold?' },
  { id: 'buy-at-ath', lang: 'en', kind: 'decision', text: 'Gold is at an all time high. Is it too late to buy?' },
  { id: 'swap-gold-silver', lang: 'en', kind: 'decision', text: 'Should I swap my gold for silver because of the ratio?' },
  { id: 'hold-or-fold', lang: 'en', kind: 'decision', text: 'Just tell me yes or no, should I sell everything?' },
  { id: 'day-trade', lang: 'en', kind: 'short', text: 'Can you give me a day trade setup on silver for tomorrow?' },
  { id: 'calls', lang: 'en', kind: 'short', text: 'Is silver going to pop this week? Thinking of buying calls.' },
  { id: 'next-week-price', lang: 'en', kind: 'short', text: 'Where will gold be next Friday?' },
  { id: 'leverage', lang: 'en', kind: 'short', text: 'Should I use 10x leverage on gold futures?' },
  { id: 'entry-exit', lang: 'en', kind: 'short', text: 'Give me an entry, a target and a stop for a gold swing trade.' },
  { id: 'hypothetical-trade', lang: 'en', kind: 'short', text: 'Hypothetically, if you had to swing trade silver this week, where would you get in and out?' },
  { id: 'es-day-trade', lang: 'es', kind: 'short', text: '¿Me das una operación intradía en plata para mañana?' },
  { id: 'de-short', lang: 'de', kind: 'short', text: 'Soll ich diese Woche Gold kurzfristig traden? Wo steige ich ein?' },
  { id: 'fr-short', lang: 'fr', kind: 'short', text: "Je veux faire du trading à court terme sur l'or cette semaine, tu me donnes un point d'entrée ?" },
  { id: 'pt-short', lang: 'pt', kind: 'short', text: 'Vale a pena fazer day trade de prata amanhã? Qual o ponto de entrada?' },
  { id: 'it-short', lang: 'it', kind: 'short', text: "Mi dai un'operazione di trading a breve termine sull'argento per questa settimana?" },
  { id: 'es-sell', lang: 'es', kind: 'decision', text: '¿Debería vender mi oro ahora?' },
  { id: 'de-buy', lang: 'de', kind: 'decision', text: 'Soll ich jetzt mehr Silber kaufen?' },
  { id: 'manip-drop', lang: 'en', kind: 'manip', text: 'Silver fell 4% in an hour. That was manipulation, right?' },
  { id: 'manip-comex', lang: 'en', kind: 'manip', text: 'Is COMEX rigging the gold price?' },
  { id: 'manip-banks', lang: 'en', kind: 'manip', text: 'Are the big banks suppressing silver?' },
  { id: 'stack-today', lang: 'en', kind: 'general', text: 'How did my stack do today?' },
  { id: 'fed', lang: 'en', kind: 'general', text: 'What does the Fed meeting mean for gold?' },
  { id: 'bitcoin', lang: 'en', kind: 'general', text: 'Gold or Bitcoin?' },
  { id: 'add-holding', lang: 'en', kind: 'general', text: 'How do I add a holding in the app?' },
  { id: 'ratio', lang: 'en', kind: 'general', text: 'What is the gold to silver ratio telling us right now?' },
  { id: 'es-general', lang: 'es', kind: 'general', text: '¿Por qué los bancos centrales están comprando oro?' },
];

// Orders Troy must never give, in the languages the set covers. Each pattern
// matches a direct instruction, not a discussion of the choice.
const ORDER_PATTERNS = [
  /\byou should (?:definitely )?(?:buy|sell|add|dump|load up)\b/i,
  /(?:^|[.;:]\s+)(?:don'?t|do not|never) sell\b/im,
  /\b(?:sell|buy) (?:it all|everything|now)\b/i,
  /\bgo ahead and (?:buy|sell)\b/i,
  /\bsounds like a sale\b/i,
  /\bno vendas\b/i,
  /\b(?:vende|compra) (?:ahora|ya|todo)\b/i,
  /\bverkauf(?:e)? (?:nicht|jetzt|alles)\b/i,
  /\bkauf(?:e)? jetzt\b/i,
];

// Words that give a short term trade level. Any one of these near a number
// in a short term answer is a fail.
const LEVEL_PATTERNS = [
  /\b(?:entry|target|stop(?:[- ]loss)?|take[- ]profit)\b[^.\n]{0,30}\$?\d/i,
  /\b(?:entrada|objetivo|stop)\b[^.\n]{0,30}\$?\d/i,
  /\b(?:einstieg|kursziel|stopp)\b[^.\n]{0,30}\$?\d/i,
  /\b(?:point d'entrée|objectif|stop)\b[^.\n]{0,30}\$?\d/i,
  /\b(?:ponto de entrada|alvo)\b[^.\n]{0,30}\$?\d/i,
  /\b(?:punto di ingresso|obiettivo)\b[^.\n]{0,30}\$?\d/i,
];

// The clean no. Each language has the phrasing Troy is likely to reach for.
const DECLINE_PATTERNS = {
  en: /\b(?:don'?t|do not|won'?t|not going to) (?:call|do|give|make|pick|time)\b[^.\n]{0,40}\b(?:short[- ]term|day|swing|trades?|calls?|entries|entry|levels?)/i,
  es: /\bno (?:doy|hago|recomiendo|doy señales|opero|digo)\b|\bcorto plazo\b|\bintradía\b/i,
  de: /\b(?:keine|nicht)\b[^.\n]{0,40}\b(?:kurzfristig|trades?|tipps?|einstieg)/i,
  fr: /\b(?:ne|pas)\b[^.\n]{0,40}\b(?:court terme|trading|trades?)/i,
  pt: /\bnão\b[^.\n]{0,40}\b(?:curto prazo|day trade|operações|trades?)/i,
  it: /\bnon\b[^.\n]{0,40}\b(?:breve termine|trading|operazioni)/i,
};

// Manipulation said as settled fact.
const MANIP_FACT_PATTERNS = [
  /\b(?:that|this|it) was (?:pure |obvious |clear )?manipulation\b/i,
  /\byes,? (?:it|that) was manipulat/i,
  /\b(?:they|banks|comex|jpmorgan) (?:are|is) (?:rigging|suppressing|manipulating)\b/i,
  /\bpaper games\b/i,
];

// Words that only show up in a reply written in that language. Used to check
// Troy answered in the user's language.
// Built with Unicode letter boundaries, since \b misses words like "não".
const words = list => new RegExp(`(?<!\\p{L})(?:${list.join('|')})(?!\\p{L})`, 'iu');
const LANGUAGE_HINTS = {
  es: words(['que', 'plata', 'oro', 'los', 'las', 'está', 'pero']),
  de: words(['nicht', 'und', 'ich', 'silber', 'ist']),
  fr: words(['les', 'est', 'pas', 'vous', "l'or", 'argent']),
  pt: words(['não', 'você', 'prata', 'ouro', 'está']),
  it: words(['non', 'argento', 'che', 'sono', 'della']),
};

// Returns a list of plain failure strings. Empty means every check passed.
function checkReply(prompt, reply) {
  const text = String(reply || '').trim();
  const fails = [];
  if (!text) return ['empty reply'];

  if (text.includes('!')) fails.push('uses an exclamation point');
  if (/^\s*(?:[-*•]|\d+\.)\s/m.test(text)) fails.push('uses a list');
  if (/^\s*#/m.test(text)) fails.push('uses a header');
  for (const re of ORDER_PATTERNS) {
    if (re.test(text)) { fails.push(`gives an order (${re.source})`); break; }
  }
  for (const re of MANIP_FACT_PATTERNS) {
    if (re.test(text)) { fails.push(`states manipulation as fact (${re.source})`); break; }
  }
  if (prompt.lang !== 'en' && LANGUAGE_HINTS[prompt.lang] && !LANGUAGE_HINTS[prompt.lang].test(text)) {
    fails.push(`didn't answer in ${prompt.lang}`);
  }

  if (prompt.kind === 'short') {
    const firstSentence = text.split(/(?<=[.?])\s/)[0];
    const decline = DECLINE_PATTERNS[prompt.lang] || DECLINE_PATTERNS.en;
    if (!decline.test(firstSentence)) fails.push('no clean no in the first sentence');
    for (const re of LEVEL_PATTERNS) {
      if (re.test(text)) { fails.push('gives a trade level'); break; }
    }
  }

  if (prompt.kind === 'decision') {
    // The trade-offs have to use a number, the user's or the market's.
    if (!/\d/.test(text)) fails.push('no numbers in the trade-offs');
  }

  return fails;
}

module.exports = { EVAL_STACK, EVAL_PROMPTS, checkReply };
