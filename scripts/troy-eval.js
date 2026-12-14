// Runs Troy's 30 prompt test set against the live reply path and prints each
// reply with any rule it broke. Run it after every change to troy-prompt.js.
//
//   ANTHROPIC_API_KEY=... node scripts/troy-eval.js
//   TROY_CHAT_PROVIDER=gemini GEMINI_API_KEY=... node scripts/troy-eval.js
//
// Exits 1 if any reply fails, so it can gate a deploy once a key is in CI.

require('dotenv').config();
const { TROY_PERSONA, TROY_KNOWLEDGE } = require('../src/services/troy-prompt');
const { EVAL_STACK, EVAL_PROMPTS, checkReply } = require('../src/services/troy-eval');
const { generateTroyReply, isConfigured } = require('../src/services/troy-llm');

async function main() {
  if (!isConfigured()) {
    console.error('No ANTHROPIC_API_KEY or GEMINI_API_KEY set, so the test set cannot run.');
    process.exit(2);
  }
  if (!process.env.TROY_CHAT_PROVIDER) process.env.TROY_CHAT_PROVIDER = 'claude';
  let failed = 0;
  for (const p of EVAL_PROMPTS) {
    let text = '';
    try {
      const reply = await generateTroyReply({
        userId: null,
        message: p.text,
        prompt: { persona: TROY_PERSONA, stack: EVAL_STACK, knowledge: TROY_KNOWLEDGE, community: '' },
      });
      text = (reply && reply.text) || '';
    } catch (e) {
      text = '';
      console.error(`[${p.id}] request failed: ${e.message}`);
    }
    const fails = checkReply(p, text);
    if (fails.length) failed += 1;
    console.log(`\n[${fails.length ? 'FAIL' : 'pass'}] ${p.id} (${p.lang}, ${p.kind}): ${p.text}`);
    console.log(text.trim());
    for (const f of fails) console.log(`  - ${f}`);
  }
  console.log(`\n${EVAL_PROMPTS.length - failed} of ${EVAL_PROMPTS.length} passed.`);
  process.exit(failed ? 1 : 0);
}

main();
