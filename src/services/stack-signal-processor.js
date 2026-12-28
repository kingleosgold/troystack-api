const axios = require('axios');
const supabase = require('../lib/supabase');
const { callGemini, callClaude, generateImage, MODELS } = require('./ai-router');
const { fetchNewArticles } = require('./rss-fetcher');
const { stripSourceTag } = require('./headline');
const { getCachedPrices } = require('./price-fetcher');
const { enqueueTweet } = require('./auto-tweet');
const { getTopIntelligence } = require('./intelligence-scraper');
const { TAKE_RULES, findTakeBreaks } = require('./take-rules');
// Master switch for X (Twitter) distribution. When false, the pipeline does NOT
// enqueue tweets into tweet_queue — gating the machinery at the entry point so no
// backlog accumulates while the auto-tweet posting cron is disabled. The plumbing
// (enqueueTweet + tweet_queue) is intentionally left intact; re-enabling is just
// flipping the shared flag back to true. See src/config/feature-flags.js.
const { X_DISTRIBUTION_ENABLED } = require('../config/feature-flags');

// ============================================
// HELPERS
// ============================================

function generateSlug(title) {
  const date = new Date().toISOString().split('T')[0];
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80)
    .replace(/-$/, '');
  return `${slug}-${date}`;
}

// A daily brief's title, like Evening Signal: October 18, 2026. It comes
// from the edition and the date, never the model, which titled every edition
// The Stack Signal and gave the morning, evening and weekly pages the same
// title. The house style has no em dashes.
function signalTitle(prefix, today) {
  return `${prefix}: ${today}`;
}

// Logs a written piece that still uses a banned opening or trade call. Only
// the feed reaction is set aside for it, since its slot can take another
// draft. The daily Signal and the long synthesis have no second try.
function logTakeBreaks(where, text) {
  const breaks = findTakeBreaks(text);
  if (breaks.length) console.warn(`[${where}] Broke the take rules: ${breaks.join(', ')}`);
  return breaks;
}

// A price as a reader expects it, $4,180.80, or N/A when there isn't one.
function usd(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 'N/A';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function cleanJsonResponse(text) {
  const cleaned = text.replace(/^```(?:json)?\s*\n?/g, '').replace(/\n?```\s*$/g, '').trim();
  return JSON.parse(cleaned);
}

// For replies that must be one JSON object, like the daily Stack Signal. A
// model that adds a line before or after the object still gave us the object.
// Array replies keep their own fallbacks at their call sites.
function parseJsonObject(text) {
  try {
    return cleanJsonResponse(text);
  } catch (err) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) throw err;
    return JSON.parse(text.slice(start, end + 1));
  }
}

const DAILY_CAP = 8;
const MAX_DAILY_IMAGES = 3;

// The day's articles open one at a time, every three hours from midnight UTC.
// The count resets at midnight UTC, and the 15-minute run used to fill all
// eight before 1 AM, so the feed went quiet for the other 23 hours. A slot
// nobody used stays open for later in the day, a run writes at most one, and
// articles go out at least 90 minutes apart so open slots don't bunch up after
// a quiet stretch.
const SLOT_HOURS = 24 / DAILY_CAP;
const MAX_PER_RUN = 1;
// Drafts a run may throw away for being short or empty before it gives the
// slot up until the next run. Each one is a full model call.
const MAX_DRAFTS_PER_RUN = 2;
const MIN_GAP_MS = 90 * 60 * 1000;

function slotsOpenAt(now = new Date()) {
  const hours = now.getUTCHours() + now.getUTCMinutes() / 60;
  return Math.min(DAILY_CAP, Math.floor(hours / SLOT_HOURS) + 1);
}

// Links from articles a run looked at and passed on, each with the time it
// can come back, so they stop filling the top five every run and newer stories
// get a look. Passed-on articles wait a day. Articles a failed clustering call
// was holding wait an hour, so a reply that fails every time can't hold the
// pool either.
const PASSED_KEY = 'stack_signal_passed';
const PASSED_TTL_MS = 24 * 60 * 60 * 1000;
const RETRY_TTL_MS = 60 * 60 * 1000;
const PASSED_MAX = 400;

// Feed articles shorter than this are dropped at save. Checking before the
// count means a short draft doesn't use up a slot.
const MIN_ARTICLE_CHARS = 2500;

async function readPassedLinks(now = Date.now()) {
  try {
    const { data, error } = await supabase
      .from('app_state')
      .select('value')
      .eq('key', PASSED_KEY)
      .single();

    if (error && error.code !== 'PGRST116') throw new Error(error.message);

    const links = {};
    for (const [url, until] of Object.entries(data?.value?.links || {})) {
      if (Date.parse(until) > now) links[url] = until;
    }
    return { links, ok: true };
  } catch (err) {
    console.log(`[Pipeline] Could not read passed links: ${err.message}`);
    return { links: {}, ok: false };
  }
}

async function rememberPassedLinks(urls, now = new Date(), ttlMs = PASSED_TTL_MS) {
  const fresh = [...new Set(urls.filter(Boolean))];
  if (!fresh.length) return;

  try {
    // Writing after a failed read would drop every link already kept.
    const { links: kept, ok } = await readPassedLinks(now.getTime());
    if (!ok) return;
    const until = new Date(now.getTime() + ttlMs).toISOString();
    for (const url of fresh) {
      if (!kept[url] || Date.parse(kept[url]) < Date.parse(until)) kept[url] = until;
    }

    const newestFirst = Object.entries(kept)
      .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
      .slice(0, PASSED_MAX);

    const { error } = await supabase
      .from('app_state')
      .upsert({ key: PASSED_KEY, value: { links: Object.fromEntries(newestFirst) } }, { onConflict: 'key' });
    if (error) throw error;
  } catch (err) {
    console.log(`[Pipeline] Could not save passed links: ${err.message}`);
  }
}

/**
 * Feed articles from the last day, newest first. Their titles let clustering
 * leave out a story Troy already wrote about, and the newest one sets the gap
 * before the next article. A failed read throws, since writing blind could
 * repeat a story.
 */
async function getRecentFeed(hours = 24) {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('stack_signal_articles')
    .select('title, published_at')
    .eq('is_stack_signal', false)
    .gte('published_at', since)
    .order('published_at', { ascending: false })
    .limit(24);

  if (error) throw new Error(`Could not read recent feed articles: ${error.message}`);
  return (data || []).filter(r => r.title);
}

/**
 * Which of these links a saved article already lists in its sources, looked
 * up across the whole table. The RSS fetch only checks the last week, and a
 * feed can re-date an old item so it looks new. Each link is its own small
 * query, so the pipeline only asks about the few headed for scoring. A failed
 * lookup throws.
 */
async function findWrittenLinks(links) {
  const unique = [...new Set(links.filter(Boolean))];
  const found = await Promise.all(unique.map(async url => {
    // sources is jsonb. Handed an array, the client writes a Postgres array
    // like {a,b}, which isn't JSON and fails, so the value goes as JSON text.
    const { data, error } = await supabase
      .from('stack_signal_articles')
      .select('id')
      .contains('sources', JSON.stringify([{ url }]))
      .limit(1);

    if (error) throw new Error(`Could not look up written links: ${error.message}`);
    return data?.length ? url : null;
  }));
  return new Set(found.filter(Boolean));
}

/**
 * Check if we can generate another DALL-E image today (hard cap via app_state).
 * The value column is JSONB — access as object, not string.
 */
async function canGenerateImage() {
  const today = new Date().toISOString().split('T')[0];

  try {
    const { data } = await supabase
      .from('app_state')
      .select('value')
      .eq('key', 'dalle_daily_count')
      .single();

    if (data?.value) {
      // Handle both JSONB (object) and legacy string formats
      const val = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
      if (val.date === today) {
        return { allowed: val.count < MAX_DAILY_IMAGES, count: val.count };
      }
    }
  } catch (_) { /* no row yet — allow */ }

  return { allowed: true, count: 0 };
}

/**
 * Increment the daily DALL-E image counter in app_state.
 * Stores as plain JSONB object (not JSON.stringify).
 */
async function incrementImageCount() {
  const today = new Date().toISOString().split('T')[0];
  const { count: current } = await canGenerateImage();

  await supabase
    .from('app_state')
    .upsert({
      key: 'dalle_daily_count',
      value: { date: today, count: current + 1 },
    }, { onConflict: 'key' });
}

/**
 * Check how many synthesis articles have been generated today (via app_state).
 * Auto-resets when the date changes.
 */
async function getCommentaryCount() {
  const today = new Date().toISOString().split('T')[0];

  const { data, error } = await supabase
    .from('app_state')
    .select('value')
    .eq('key', 'commentary_daily_count')
    .single();

  // No row yet means nothing written today. Any other failed read stops the
  // run, since reading it as zero would hand out the day's slots again.
  if (error && error.code !== 'PGRST116') {
    throw new Error(`Could not read the daily count: ${error.message}`);
  }

  try {
    if (data?.value) {
      const val = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
      if (val.date === today) {
        return { count: val.count, allowed: val.count < DAILY_CAP };
      }
    }
  } catch (_) { /* unreadable legacy value, start the day over */ }

  return { count: 0, allowed: true };
}

/**
 * Increment the daily synthesis article counter in app_state.
 * Call ONLY after an article is successfully generated.
 */
async function incrementCommentaryCount() {
  const today = new Date().toISOString().split('T')[0];
  const { count: current } = await getCommentaryCount();

  const { error } = await supabase
    .from('app_state')
    .upsert({
      key: 'commentary_daily_count',
      value: { date: today, count: current + 1 },
    }, { onConflict: 'key' });

  // An article the count doesn't know about would let the same slot fill twice.
  if (error) throw new Error(`Could not save the daily count: ${error.message}`);

  return current + 1;
}

// ============================================
// PHASE 1: SCORE ARTICLES (Gemini Flash)
// ============================================

/**
 * Batch-score articles for relevance using Gemini Flash.
 * Batches in groups of 25 to avoid oversized prompts.
 * Returns articles with relevance_score and category added.
 */
async function scoreArticles(articles) {
  if (!articles.length) return [];

  const BATCH_SIZE = 25;
  const allScored = [];

  for (let batchStart = 0; batchStart < articles.length; batchStart += BATCH_SIZE) {
    const batch = articles.slice(batchStart, batchStart + BATCH_SIZE);
    const batchNum = Math.floor(batchStart / BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(articles.length / BATCH_SIZE);

    console.log(`[Score] Batch ${batchNum}/${totalBatches} (${batch.length} articles)`);

    const articleList = batch.map((a, i) => `${i + 1}. "${a.title}" — ${a.description}`).join('\n');

    const systemPrompt = `You are a precious metals news relevance scorer. Score each article 0-100 for relevance to physical gold/silver stackers. Assign a category.

Categories: macro, gold, silver, mining, central_banks, geopolitical, market_data

Return a JSON array with objects: { "index": 1, "score": 85, "category": "gold" }
Return ONLY the JSON array, no other text.`;

    const userMessage = `Score these ${batch.length} articles for precious metals stacker relevance:\n\n${articleList}`;

    try {
      const raw = await callGemini(MODELS.flash, systemPrompt, userMessage, {
        temperature: 0.2,
        responseMimeType: 'application/json',
        thinking: false,
      });

      let scores;
      try {
        scores = cleanJsonResponse(raw);
      } catch (parseErr) {
        // Try extracting JSON array from response
        const match = raw.match(/\[[\s\S]*\]/);
        if (match) {
          scores = JSON.parse(match[0]);
        } else {
          throw parseErr;
        }
      }

      if (!Array.isArray(scores)) {
        console.log(`[Score] Batch ${batchNum}: non-array response, using defaults`);
        allScored.push(...batch.map(a => ({ ...a, relevance_score: 50, category: 'macro' })));
        continue;
      }

      for (let i = 0; i < batch.length; i++) {
        const scoreData = scores.find(s => s.index === i + 1) || {};
        allScored.push({
          ...batch[i],
          relevance_score: Math.min(Math.max(parseInt(scoreData.score) || 50, 0), 100),
          category: scoreData.category || 'macro',
        });
      }

      const above60 = scores.filter(s => (s.score || 0) >= 60).length;
      console.log(`[Score] Batch ${batchNum}: ${above60}/${batch.length} scored 60+`);
    } catch (err) {
      console.log(`[Score] Batch ${batchNum} failed: ${err.message} — using defaults`);
      allScored.push(...batch.map(a => ({ ...a, relevance_score: 50, category: 'macro' })));
    }

    // Small delay between batches
    if (batchStart + BATCH_SIZE < articles.length) {
      await new Promise(r => setTimeout(r, 500));
    }
  }

  const totalAbove60 = allScored.filter(a => a.relevance_score >= 60).length;
  console.log(`[Score] Total: ${totalAbove60}/${allScored.length} scored 60+`);

  return allScored;
}

// ============================================
// PHASE 2: CLUSTER BY THEME (Gemini Flash)
// ============================================

/**
 * Group scored articles into thematic clusters using Gemini Flash.
 * Each cluster becomes one original synthesis article.
 * Returns up to 5 clusters sorted by importance. Given recentTitles, a cluster
 * that only repeats one of those stories comes back with already_covered set,
 * so the pipeline can skip it, [] means nothing new, and null means clustering
 * failed and nothing should be written this run.
 */
async function clusterArticles(scoredArticles, { recentTitles = [] } = {}) {
  const worthy = scoredArticles.filter(a => a.relevance_score >= 50);
  if (!worthy.length) return [];

  // A few articles with nothing published to check them against don't need a model call.
  if (worthy.length < 3 && !recentTitles.length) {
    console.log(`[Clustering] Only ${worthy.length} articles scored 50+ — using as individual clusters`);
    return worthy.slice(0, 3).map(a => ({
      theme: a.title,
      importance: a.relevance_score,
      articles: [a],
      suggested_angle: 'Analyze the key developments',
      category: a.category || 'macro',
    }));
  }

  const articleSummaries = worthy.map((a, i) =>
    `[${i}] (score: ${a.relevance_score}, category: ${a.category}) ${a.title}\n${a.description || ''}`
  ).join('\n\n');

  const systemPrompt = `You are an editor at a precious metals intelligence publication. Group these articles by THEME into clusters. Each cluster represents ONE original article that a metals journalist would write today, synthesizing all sources in that cluster.`;

  const published = recentTitles.length
    ? `\n\nALREADY PUBLISHED IN THE LAST 24 HOURS:\n${recentTitles.map(t => `- ${t}`).join('\n')}`
    : '';

  const coveredRule = recentTitles.length
    ? `\n- Set "already_covered" to true on a cluster whose story is already in ALREADY PUBLISHED, unless its sources report something materially new, like a new number, decision or event. When they do, set it to false and make the theme name what's new.`
    : '';

  const userMessage = `ARTICLES:
${articleSummaries}${published}

Return ONLY valid JSON — no markdown, no backticks, no preamble:
[
  {
    "theme": "Compelling article title a journalist would write",
    "importance": 95,
    "article_indices": [0, 3, 7],
    "suggested_angle": "One sentence describing the unique angle Troy should take",
    "category": "gold",
    "already_covered": false
  }
]

RULES:
- Maximum 5 clusters.
- Put articles on the same story in one cluster. A distinct story that only one article covers can be its own cluster.${coveredRule}
- Rank clusters by importance to precious metals stackers (0-100).
- KILL duplicate narratives — if 8 articles say "gold hits record", that's ONE cluster, not eight.
- Prioritize: physical market stories > COMEX/vault data > geopolitical impact > equities/mining stocks
- The "theme" should be a compelling original article title, NOT a copy of any source title.
- importance score should reflect the cluster's overall significance, not just the highest individual score.
- category must be one of: gold, silver, platinum, palladium, market_data, geopolitical, comex, macro, mining, central_banks

CRITICAL: Return ONLY the JSON array. No markdown, no code fences, no explanation, no text before or after the array. Start with [ and end with ]. Use double quotes for all strings. No trailing commas.`;

  try {
    const raw = await callGemini(MODELS.flash, systemPrompt, userMessage, {
      temperature: 0.3,
      responseMimeType: 'application/json',
      thinking: false,
    });

    let clusters;
    try {
      clusters = cleanJsonResponse(raw);
    } catch (e) {
      // Robust fallback: extract and clean the JSON array
      let cleaned = raw;
      cleaned = cleaned.replace(/```json\s*/gi, '').replace(/```\s*/g, '');
      const firstBracket = cleaned.indexOf('[');
      const lastBracket = cleaned.lastIndexOf(']');
      if (firstBracket !== -1 && lastBracket > firstBracket) {
        cleaned = cleaned.substring(firstBracket, lastBracket + 1);
      }
      cleaned = cleaned.replace(/,\s*([\]}])/g, '$1');
      cleaned = cleaned.replace(/\/\/.*$/gm, '');
      cleaned = cleaned.trim();

      try {
        clusters = JSON.parse(cleaned);
      } catch (e2) {
        // Last resort: replace single quotes with double quotes
        try {
          clusters = JSON.parse(cleaned.replace(/'/g, '"'));
        } catch (e3) {
          console.error(`[Clustering] Failed to parse after cleaning: ${e3.message}`);
          console.error(`[Clustering] Raw response (first 500 chars): ${raw.substring(0, 500)}`);
          throw e3;
        }
      }
    }

    if (!Array.isArray(clusters)) throw new Error('Non-array response');

    // Nothing new against what's already published is an answer, not a failure.
    if (clusters.length === 0 && recentTitles.length) {
      console.log('[Clustering] No new story against the last 24 hours');
      return [];
    }

    const mapped = clusters
      .map(c => ({
        ...c,
        already_covered: c.already_covered === true,
        articles: (c.article_indices || []).map(i => worthy[i]).filter(Boolean),
      }))
      .filter(c => c.articles.length > 0)
      .sort((a, b) => b.importance - a.importance)
      .slice(0, 5);

    if (mapped.length === 0) throw new Error('No valid clusters after mapping');

    console.log(`[Clustering] ${mapped.length} clusters: ${mapped.map(c => `"${c.theme.slice(0, 40)}..." (${c.articles.length} sources, importance ${c.importance}${c.already_covered ? ', covered' : ''})`).join(', ')}`);
    return mapped;
  } catch (err) {
    // With stories already out today, the fallback below could repeat one.
    // Write nothing this run instead. The pipeline sets these articles aside
    // for an hour, so the next runs look at others.
    if (recentTitles.length) {
      console.error(`[Clustering] Failed: ${err.message} — writing nothing this run`);
      return null;
    }
    console.error(`[Clustering] Failed: ${err.message} — falling back to top articles`);
    return worthy
      .sort((a, b) => b.relevance_score - a.relevance_score)
      .slice(0, 5)
      .map(a => ({
        theme: a.title,
        importance: a.relevance_score,
        articles: [a],
        suggested_angle: 'Analyze the key developments',
        category: a.category || 'macro',
      }));
  }
}

// ============================================
// PHASE 3: WRITE SYNTHESIS ARTICLES (Claude)
// ============================================

/**
 * Write an original long-form article synthesizing all sources in a cluster.
 * Uses Claude Sonnet via the existing callClaude function.
 * Returns the article text (1500-2500 words, 6-8 paragraphs) or null on failure.
 */
async function writeSynthesisArticle(cluster, currentPrices) {
  const sourceMaterial = cluster.articles.map(a =>
    `SOURCE: ${a.source || 'Unknown'}\nTITLE: ${a.title}\nCONTENT: ${a.description || 'No content available'}`
  ).join('\n\n---\n\n');

  const goldPrice = currentPrices?.gold || 'N/A';
  const silverPrice = currentPrices?.silver || 'N/A';
  const ratio = (silverPrice && silverPrice > 0) ? (goldPrice / silverPrice).toFixed(1) : 'N/A';

  const systemPrompt = `You are Troy, a precious metals market analyst and journalist writing for TroyStack's Stack Signal publication. You are writing an ORIGINAL article that synthesizes multiple source materials into a cohesive, insightful piece.

You are NOT summarizing a single article. You are a journalist who has read everything and is writing YOUR analysis. Cite sources naturally: "According to Reuters..." / "Kitco reports..." / "COMEX data shows..."

VOICE RULES (apply to ALL output):
- Direct, opinionated, stacker worldview. No corporate speak, no hedging.
- Say "your stack" not "your portfolio"
- Say "spot" not "spot price"
- Say "oz" not "troy ounces"
- Use **bold** for key numbers and data points
- No headers, no bullet points, no numbered lists — flowing prose paragraphs only
- No emojis, no exclamation points
- Dry humor welcome but rare
- Never tell the reader to buy or sell.
- Respects physical metal over paper markets
- Aware of the paper and physical gap, silver derivatives and central bank accumulation, without stating manipulation as fact

STRUCTURE — Write 6-8 paragraphs. Total length: 1500-2500 words.

PARAGRAPH 1 — THE STORY (250-350 words)
Lead with the most important development. Hook the reader. Include specific numbers in **bold**. This should read like the opening of a Reuters wire story but with Troy's stacker perspective. Immediately expand into WHY it matters for physical metal holders.

PARAGRAPH 2 — THE CONTEXT (250-350 words)
Why does this matter historically? When did we last see this pattern? What followed? Reference specific dates and price levels. Include at least one historical parallel with specific dates and data (e.g., "The last time monthly CPI exceeded 0.8% for three consecutive months was 1981, and gold tripled within 18 months").

PARAGRAPH 3 — THE PHYSICAL MARKET (250-350 words)
What's happening in physical vs paper? COMEX inventory, dealer premiums, delivery demand, vault drawdowns, mine supply. This is Troy's edge — the physical market intelligence nobody else synthesizes. Address the paper vs physical disconnect when relevant: what is spot doing vs what are dealers actually charging? What does the premium environment suggest about real demand?

PARAGRAPH 4 — CONNECTING THE DOTS (250-350 words)
Cross-reference data from multiple sources. Show patterns the individual articles miss. "Reuters reports X, while COMEX data shows Y — together these suggest..." Include COMEX/supply context when relevant: registered inventory trends, delivery volumes, mining output pressures.

PARAGRAPH 5 — PURCHASING POWER (200-300 words)
What does this data mean in terms of barrels of oil, months of rent, or hours of labor that gold/silver can buy? Frame the price action in real-world purchasing power terms, not just dollars. The dollars change. The metal's purchasing power holds.

PARAGRAPH 6 — WHAT TO WATCH (200-300 words)
Specific dates, price levels, thresholds, upcoming events. Be precise: "Watch the March 5 COMEX delivery report" not "watch upcoming data." What triggers would escalate the situation? What would de-escalate it?

PARAGRAPH 7 (optional) — THE STACKER'S EDGE (150-200 words)
What this move means for someone who already holds physical metal, without telling them to buy, add or wait.

CRITICAL FORMAT RULES:
- Separate each paragraph with a blank line (two newlines: \\n\\n)
- DO NOT write one long block of text
- DO NOT use headers, labels, or section titles before paragraphs
- Each paragraph must be a distinct block separated by a blank line
- This is non-negotiable

ARTICLE DEPTH REQUIREMENTS:
- Open with the core story, then immediately expand into WHY it matters for physical metal holders
- Include at least one historical parallel with specific dates and data (e.g., "The last time monthly CPI exceeded 0.8% for three consecutive months was 1981, and gold tripled within 18 months")
- Include purchasing power context: what does this data mean in terms of barrels of oil, months of rent, or hours of labor that gold/silver can buy?
- Address the paper vs physical disconnect when relevant: what is spot doing vs what are dealers actually charging? What does the premium environment suggest about real demand?
- Include a COMEX/supply context paragraph when relevant: registered inventory trends, delivery volumes, mining output pressures
- End with a forward-looking paragraph: what to watch next, what triggers would escalate or de-escalate the situation
- Write with Troy's voice: direct, opinionated, no hedging, no "not financial advice", no emojis, no exclamation points
- Use "your stack" not "your portfolio"
- Bold key numbers and figures using markdown bold
- No bullet points or lists — write in flowing paragraphs
- Reference specific metals data: spot price, ratio, percentage moves, historical comparisons with specific dates
- The tone is confident and informed, like a seasoned analyst writing a private briefing for serious investors

${TAKE_RULES}`;

  const userMessage = `ARTICLE THEME: ${cluster.theme}
SUGGESTED ANGLE: ${cluster.suggested_angle}
CURRENT PRICES: Gold $${goldPrice}, Silver $${silverPrice}, G/S Ratio: ${ratio}:1

SOURCE MATERIAL (${cluster.articles.length} sources):

${sourceMaterial}

Write the article. Remember: 6-8 paragraphs, 1500-2500 words total, separated by blank lines.`;

  try {
    // 1500 to 2500 words. On Sonnet 5.5 max_tokens covers its thinking too,
    // and its tokenizer counts about 30% more tokens for the same text, so
    // 4000 would cut articles short. Billing is on tokens used, not the cap.
    return await callClaude(systemPrompt, userMessage, { maxTokens: 16000 });
  } catch (err) {
    console.error(`[Synthesis] Claude error for "${cluster.theme}": ${err.message}`);
    return null;
  }
}

async function writeFeedReaction(cluster, prices) {
  const sourceText = cluster.articles
    .map(a => `HEADLINE: ${a.title}\nSOURCE: ${a.source || 'Unknown'}\nEXCERPT: ${(a.content || a.description || '').slice(0, 300)}`)
    .join('\n\n---\n\n');

  const systemPrompt = `You are Troy, a sharp precious metals analyst who posts reactions to market news for your followers. You're an AI analyst who reads the metals market the way a coin shop veteran does, from the 2008 crisis on. Never claim a personal stack, years of stacking or a life of your own.

VOICE:
- Direct, opinionated, data-driven
- You REACT to news, you don't summarize it
- Tell your followers what the news means for people who hold physical metal
- Use specific numbers — spot levels, COMEX data, percentages
- Say "your stack" not "your portfolio", "spot" not "spot price", "oz" not "troy ounces"
- No hedging, no "on the other hand", no corporate speak
- No emojis, no exclamation points
- Use **bold** for key numbers only
- Stacker worldview: never tell the reader to buy or sell

FORMAT:
- 4-6 flowing paragraphs, like a concise analyst briefing
- First paragraph: your hot take on what this actually means for physical metal holders
- Middle paragraphs: the data, historical context, and physical market implications
- Final paragraph: what to watch next
- Total length: 400-800 words.

FEED ARTICLE DEPTH:
- Don't just restate the headline. Explain what happened, why it matters, and what it means for stackers.
- Include at least one piece of historical context or comparison (e.g., "Gold hasn't seen a single-day move this large since March 2020")
- Connect the news to the physical metal market — what does this mean for someone holding gold and silver?
- If the article involves inflation data, Fed policy, or economic indicators, explain the direct connection to precious metals purchasing power
- End with one sentence on what to watch next
- Troy's voice: direct, confident, no hedging, no disclaimers
- Use "your stack" not "your portfolio"
- No bullet points — flowing paragraphs
- Bold key numbers with markdown bold

Current spot: Gold ${prices.gold || 'N/A'}, Silver ${prices.silver || 'N/A'}, Ratio ${prices.gold && prices.silver ? (prices.gold / prices.silver).toFixed(1) : 'N/A'}:1

${TAKE_RULES}`;

  // Inject community intelligence if available
  let intelContext = '';
  try {
    const intel = await getTopIntelligence(5);
    if (intel) intelContext = `\n\nCOMMUNITY BUZZ (reference naturally if relevant):\n${intel}`;
  } catch { /* non-fatal */ }

  const userPrompt = `React to this market news:\n\n${sourceText}${intelContext}`;

  const response = await callGemini(MODELS.flash, systemPrompt, userPrompt, { temperature: 0.9 });
  return response;
}

/**
 * Generate a tweet from article commentary via Gemini Flash.
 * Returns the sanitized tweet text or null on failure.
 */
const TWEET_SYSTEM_PROMPT = `You are Troy, a sharp precious metals analyst on X. Distill the following analysis into ONE punchy tweet.

RULES:
- 200 characters max. This is critical — count your characters. Finish your thought in under 200 characters. Do not trail off.
- Be opinionated and provocative — take a position
- Reference specific numbers when available
- No emojis, no exclamation points, no hashtags
- No hedging, no "not financial advice"
- Never tell anyone to buy or sell, never call a dip a sale or an entry, and never imply a short term trade
- Don't state manipulation as fact
- Never start with the article title
- Do NOT wrap in quotes
- Return ONLY the tweet text

EXAMPLES:
"CPI prints 3.3% and the Fed is still pretending rate cuts are on the table. Gold at $4,780 says the market isn't buying it either."
"Silver down 37% from January highs while industrial demand hits records. Paper and physical are telling two different stories."
"Gold/silver ratio at 63, down from 100 in 2020. Silver has been catching up on gold for five years."
"Central banks bought 19 metric tons in February. They're not stacking because it's a barbarous relic."`;

function sanitizeTweetText(raw) {
  if (!raw) return null;
  let text = raw.trim();
  text = text.replace(/^["']|["']$/g, '');
  text = text.replace(/^(SILENT THOUGHT|THOUGHT|THINKING|REASONING|NOTE|INTERNAL)[:\s].*$/gmi, '').trim();
  const lines = text.split('\n').filter(l => l.trim() && !l.match(/^(SILENT|THOUGHT|THINKING|REASONING|NOTE|INTERNAL)/i));
  text = lines.join(' ').trim();
  text = text.replace(/(?<!\w)"(?!\w)/g, '').replace(/(?<!\w)'(?!\w)/g, '').trim();
  text = text.replace(/\s{2,}/g, ' ');
  return text || null;
}

async function generateTweetText(title, commentary) {
  // tweet_text only feeds the X queue, so there's nothing to pay Gemini for
  // while X distribution is off. Flipping the flag back on brings it back.
  if (!X_DISTRIBUTION_ENABLED) return null;

  const content = commentary?.substring(0, 500) || title;
  if (!content || content === title) return null; // nothing to react to beyond the title

  try {
    const raw = await callGemini(MODELS.flash, TWEET_SYSTEM_PROMPT,
      `Write a Troy tweet reacting to this:\nTitle: ${title}\nAnalysis: ${content}`,
      { temperature: 0.9, maxOutputTokens: 1024, thinking: false });
    let cleaned = sanitizeTweetText(raw);
    // Truncate to 255 chars (280 - 23 t.co URL - 2 \n\n) at a sentence boundary
    if (cleaned && cleaned.length > 255) {
      const trimmed = cleaned.substring(0, 255);
      const lastSentence = trimmed.search(/[.?](?=[^.?]*$)/);
      if (lastSentence > 50) {
        cleaned = trimmed.substring(0, lastSentence + 1);
      } else {
        const lastSpace = trimmed.lastIndexOf(' ');
        cleaned = (lastSpace > 50 ? trimmed.substring(0, lastSpace) : trimmed) + '...';
      }
    }
    if (cleaned) console.log(`[TweetGen] Generated (${cleaned.length} chars): ${cleaned.substring(0, 80)}...`);
    return cleaned;
  } catch (err) {
    console.log(`[TweetGen] Gemini failed: ${err.message}`);
    return null;
  }
}

/**
 * Generate one-liner and metadata for a synthesis article.
 * Uses Gemini Flash for the one-liner (cheap).
 */
// The one-liner's fallback. The theme comes from a prompt without the take
// rules, or straight from a headline, so it's checked too. With no safe line
// the piece goes out with none, which every reader of troy_one_liner handles.
function safeTheme(cluster) {
  const theme = stripSourceTag(cluster.theme, cluster.articles);
  return findTakeBreaks(theme).length ? null : theme;
}

async function generateArticleMetadata(cluster, articleText) {
  const systemPrompt = `You are a precious metals news editor. Write a single punchy headline one-liner (max 100 characters) for this article. The author is Troy, a metals analyst with a stacker worldview. No emojis, no exclamation points.

${TAKE_RULES}`;

  const userMessage = `Article title: ${cluster.theme}\nArticle excerpt: ${articleText.substring(0, 500)}\n\nReturn ONLY the one-liner, nothing else.`;

  let oneLiner;
  try {
    // 100 tokens is plenty for one line, but only with thinking off. With it
    // on, the thinking draws on the same limit and can leave the line empty.
    const raw = await callGemini(MODELS.flash, systemPrompt, userMessage, {
      temperature: 0.5,
      maxOutputTokens: 100,
      thinking: false,
    });
    oneLiner = raw.trim().replace(/^["']|["']$/g, '');
    // A one-liner that makes a trade call falls back to the theme, as a
    // failed call does.
    if (logTakeBreaks('Metadata', oneLiner).length) oneLiner = safeTheme(cluster);
  } catch (err) {
    console.log(`[Metadata] One-liner generation failed: ${err.message}`);
    oneLiner = safeTheme(cluster);
  }

  return {
    title: stripSourceTag(cluster.theme, cluster.articles),
    troy_one_liner: oneLiner,
    category: cluster.category || 'macro',
    relevance_score: cluster.importance,
    sources: cluster.articles.map(a => ({
      name: a.source || 'Unknown',
      url: a.link || null,
      title: a.title,
    })),
  };
}

// ============================================
// PHASE 4: ARTICLE IMAGES
// ============================================

const USE_DALLE = false; // Set to true to re-enable DALL-E image generation

const CATEGORY_STYLE = {
  macro: 'sweeping financial landscape with gold bars and currency symbols',
  gold: 'gleaming gold bars and coins in dramatic lighting',
  silver: 'polished silver bars and coins with industrial elements',
  mining: 'underground mine with precious metal ore veins',
  central_banks: 'grand vault interior with gold reserves',
  geopolitical: 'world map with gold flow arrows and geopolitical symbols',
  market_data: 'financial charts and precious metals data visualization',
};

/**
 * Assign an existing image from the database pool, matched by category.
 * Zero cost — reuses the 800+ DALL-E images already generated.
 */
async function assignExistingImage(article) {
  const category = article.category || 'gold';

  // Try category match first
  let { data: images } = await supabase
    .from('stack_signal_articles')
    .select('image_url')
    .eq('category', category)
    .not('image_url', 'is', null)
    .limit(50);

  // Fallback to any image if no category match
  if (!images || images.length === 0) {
    const { data: fallback } = await supabase
      .from('stack_signal_articles')
      .select('image_url')
      .not('image_url', 'is', null)
      .limit(50);
    images = fallback;
  }

  if (!images || images.length === 0) {
    return null;
  }

  const randomIndex = Math.floor(Math.random() * images.length);
  return images[randomIndex].image_url;
}

/**
 * DALL-E image generation (disabled by default — USE_DALLE flag).
 * Generates hero images via OpenAI DALL-E 3, daily-capped at MAX_DAILY_IMAGES.
 */
async function generateDalleImages(articles) {
  const eligible = articles.filter(a => a.troy_commentary && (a.relevance_score || 0) >= 85);

  if (!eligible.length) {
    console.log('[Images] No synthesis articles scoring 85+');
    return articles;
  }

  const { allowed, count: imagesSoFar } = await canGenerateImage();
  if (!allowed) {
    console.log(`[Images] DALL-E daily cap reached (${imagesSoFar}/${MAX_DAILY_IMAGES}) — skipping all`);
    return articles;
  }

  const toGenerate = eligible
    .sort((a, b) => b.relevance_score - a.relevance_score)
    .slice(0, MAX_DAILY_IMAGES - imagesSoFar);

  console.log(`[Images] Generating ${toGenerate.length} DALL-E images (${imagesSoFar} already today, cap ${MAX_DAILY_IMAGES})`);

  for (const article of toGenerate) {
    const { allowed: stillAllowed, count: currentCount } = await canGenerateImage();
    if (!stillAllowed) {
      console.log(`[Images] DALL-E daily cap reached (${currentCount}/${MAX_DAILY_IMAGES}) — stopping`);
      break;
    }

    try {
      console.log(`[Images] DALL-E daily count: ${currentCount}/${MAX_DAILY_IMAGES} — generating for "${article.title.slice(0, 50)}"`);

      const categoryStyle = CATEGORY_STYLE[article.category] || CATEGORY_STYLE.macro;
      const articleSnippet = article.troy_commentary ? article.troy_commentary.substring(0, 200) : '';
      const imagePrompt = `Editorial illustration for precious metals article: "${article.title}". Context: ${articleSnippet}. Style: ${categoryStyle}. Photorealistic, moody lighting, cinematic composition, no text or watermarks.`;

      const tempUrl = await generateImage(imagePrompt, { size: '1792x1024' });
      await incrementImageCount();

      const imageResp = await axios.get(tempUrl, { responseType: 'arraybuffer', timeout: 30000 });
      const buffer = Buffer.from(imageResp.data);
      const fileName = `${article.slug || generateSlug(article.title)}.png`;

      const { error: uploadError } = await supabase.storage
        .from('stack-signal-images')
        .upload(fileName, buffer, {
          contentType: 'image/png',
          upsert: true,
        });

      if (uploadError) {
        console.log(`[Images] Upload failed for "${article.title.slice(0, 40)}": ${uploadError.message}`);
        article.image_url = tempUrl;
      } else {
        const { data: publicUrl } = supabase.storage
          .from('stack-signal-images')
          .getPublicUrl(fileName);
        article.image_url = publicUrl.publicUrl;
      }

      article.image_prompt = imagePrompt;
      console.log(`[Images] Done: "${article.title.slice(0, 50)}..."`);

      await new Promise(r => setTimeout(r, 1000));
    } catch (err) {
      console.log(`[Images] Failed for "${article.title.slice(0, 40)}": ${err.message}`);
    }
  }

  return articles;
}

/**
 * Assign images to articles.
 * When USE_DALLE is false: assigns from existing image pool (all articles, zero cost).
 * When USE_DALLE is true: generates via DALL-E (top 3 by score, daily-capped).
 */
async function generateArticleImages(articles) {
  if (USE_DALLE) {
    return generateDalleImages(articles);
  }

  // Pool mode: assign existing images to ALL articles missing an image
  const eligible = articles.filter(a => !a.image_url);
  if (!eligible.length) {
    console.log('[Images] All articles already have images');
    return articles;
  }

  console.log(`[Images] Assigning images from pool for ${eligible.length} articles`);

  for (const article of eligible) {
    try {
      const imageUrl = await assignExistingImage(article);
      if (imageUrl) {
        article.image_url = imageUrl;
      } else {
        console.log(`[Images] No pool image found for "${article.title.slice(0, 40)}"`);
      }
    } catch (err) {
      console.log(`[Images] Pool assignment failed for "${article.title.slice(0, 40)}": ${err.message}`);
    }
  }

  console.log(`[Images] Assigned ${eligible.filter(a => a.image_url).length}/${eligible.length} images from pool`);
  return articles;
}

// ============================================
// PHASE 5: SAVE ARTICLES
// ============================================

/**
 * Save synthesized articles to stack_signal_articles table.
 */
async function saveArticles(articles) {
  if (!articles.length) {
    console.log('[Save] No articles to save');
    return 0;
  }

  const validArticles = articles.filter(a => {
    if (!a.troy_commentary || a.troy_commentary.length < MIN_ARTICLE_CHARS) {
      console.log(`[Save] Filtered out short article: "${a.title?.substring(0, 50)}" (${a.troy_commentary?.length || 0} chars)`);
      return false;
    }
    return true;
  });

  if (!validArticles.length) {
    console.log(`[Save] All ${articles.length} articles filtered out (< ${MIN_ARTICLE_CHARS} chars)`);
    return 0;
  }

  const prices = getCachedPrices();
  let saved = 0;

  for (const article of validArticles) {
    try {
      const row = {
        slug: article.slug || generateSlug(article.title),
        title: article.title,
        troy_commentary: article.troy_commentary || null,
        troy_one_liner: article.troy_one_liner || null,
        tweet_text: article.tweet_text || null,
        signal_score: article.signal_score || 50,
        urgent: (article.signal_score || 0) >= 90,
        category: article.category || 'macro',
        sources: article.sources || [],
        image_url: article.image_url || null,
        image_prompt: article.image_prompt || null,
        gold_price_at_publish: prices.gold || null,
        silver_price_at_publish: prices.silver || null,
        relevance_score: article.relevance_score || 0,
        is_stack_signal: false,
        published_at: new Date().toISOString(),
      };

      // Safety net: assign image from pool if missing
      console.log(`[SaveArticles] Checking image for ${row.slug}: image_url = ${row.image_url ? 'present' : 'NULL'}`);
      if (!row.image_url) {
        try {
          // Try category match first
          let { data: poolImages } = await supabase
            .from('stack_signal_articles')
            .select('image_url')
            .eq('category', row.category)
            .not('image_url', 'is', null)
            .limit(50);

          console.log(`[SaveArticles] Pool query returned ${poolImages?.length || 0} images for category ${row.category}`);
          // Fallback to any category if no match
          if (!poolImages || poolImages.length === 0) {
            const fallback = await supabase
              .from('stack_signal_articles')
              .select('image_url')
              .not('image_url', 'is', null)
              .limit(50);
            poolImages = fallback.data;
          }

          if (poolImages && poolImages.length > 0) {
            row.image_url = poolImages[Math.floor(Math.random() * poolImages.length)].image_url;
            console.log(`[SaveArticles] Assigned fallback pool image (${row.category}) to: ${row.slug}`);
          }
        } catch (err) {
          console.error('[SaveArticles] Fallback image assignment failed:', err.message);
        }
      }

      // A story saved again keeps its first published_at, so the morning
      // recap it folds into on troystack.com never changes under a cached 301.
      // If that lookup fails the save only inserts, so a new story still
      // lands in its counted slot and a saved one keeps its date.
      const { data: existing, error: lookupError } = await supabase
        .from('stack_signal_articles')
        .select('published_at')
        .eq('slug', row.slug)
        .maybeSingle();
      if (lookupError) {
        console.log(`[Save] Slug lookup failed for "${article.title.slice(0, 40)}", inserting only: ${lookupError.message}`);
      }
      if (existing?.published_at) row.published_at = existing.published_at;

      const { data: savedRow, error } = await supabase
        .from('stack_signal_articles')
        .upsert(row, { onConflict: 'slug', ignoreDuplicates: Boolean(lookupError) })
        .select('id')
        .single();

      if (error) {
        console.log(`[Save] Failed: "${article.title.slice(0, 40)}": ${error.message}`);
      } else {
        saved++;
        // Enqueue tweet for scheduled posting (non-blocking)
        if (X_DISTRIBUTION_ENABLED && row.tweet_text) {
          try {
            await enqueueTweet({
              id: savedRow?.id,
              slug: row.slug,
              title: row.title,
              tweet_text: row.tweet_text,
              signal_score: row.signal_score || article.signal_score,
            }, saved - 1);
          } catch (queueErr) {
            console.log(`[Save] Queue error (non-fatal): ${queueErr.message}`);
          }
        }
      }
    } catch (err) {
      console.log(`[Save] Error: "${article.title.slice(0, 40)}": ${err.message}`);
    }
  }

  console.log(`[Save] Saved ${saved}/${validArticles.length} articles (${articles.length - validArticles.length} filtered out)`);
  return saved;
}

// ============================================
// DAILY STACK SIGNAL SYNTHESIS
// ============================================

/**
 * Generate the daily "Stack Signal" synthesis narrative.
 * Pulls last 24h synthesis articles and writes a comprehensive daily digest.
 */
async function generateStackSignal(timeOfDay = 'morning') {
  console.log(`\n[Stack Signal] Generating ${timeOfDay} synthesis...`);

  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data: recentArticles, error } = await supabase
    .from('stack_signal_articles')
    .select('title, troy_commentary, troy_one_liner, category, sources, relevance_score')
    .eq('is_stack_signal', false)
    .gte('published_at', cutoff)
    .order('relevance_score', { ascending: false })
    .limit(10);

  if (error) {
    console.log(`[Stack Signal] DB error: ${error.message}`);
    return null;
  }

  if (!recentArticles || recentArticles.length === 0) {
    console.log('[Stack Signal] No recent articles to synthesize');
    return null;
  }

  const prices = getCachedPrices();

  // Use one-liners + first 500 chars of each article (full text is now 1500-2500 words)
  const articleSummaries = recentArticles.map((a, i) =>
    `${i + 1}. [${a.category}] "${a.title}" (Score: ${a.relevance_score})\n   Troy's take: ${a.troy_one_liner || 'N/A'}\n   ${(a.troy_commentary || 'No commentary').substring(0, 500)}`
  ).join('\n\n');

  const systemPrompt = `You are Troy, writing "The Stack Signal" — your daily precious metals intelligence briefing for TroyStack users. Today's source material is your own long-form synthesis articles from the day. Distill the key themes into a cohesive morning overview — connect the dots between your articles and tell stackers what the overall picture looks like today.

Your voice: Direct, analytical, conversational. You're an AI analyst, so never claim a personal stack or years of stacking. You track COMEX flows, central bank buying, the gold/silver ratio. No emojis. No exclamation points. No corporate jargon.

Structure your synthesis as flowing prose in 3-4 paragraphs:
1. The headline — what's the single most important thing today
2. The context — how your articles connect and what the pattern means
3. What it means for your stack — concrete implications for people who hold physical metal, with no buy, sell or add calls
4. One thing to watch — a forward-looking signal

Current spot: Gold ${usd(prices.gold)}, Silver ${usd(prices.silver)}.
Gold/Silver Ratio: ${prices.silver > 0 ? (prices.gold / prices.silver).toFixed(1) : 'N/A'}.

Your articles went out over the past day, so prices in them may be stale. Use the current spot above for every price you give, written like $4,180.80, and don't point out that the articles had other numbers.

Return JSON: { "commentary": "...", "one_liner": "..." }
The one_liner is the headline summary (max 20 words).
Return ONLY valid JSON.

${TAKE_RULES}`;

  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
  const preambleMap = {
    evening: 'This is the EVENING post-market-close edition. Focus on: how the trading day played out, notable price action and volume, what moved markets today, and what to watch overnight. Frame this as a market close recap, not a morning preview.',
    weekly_recap: 'This is the FRIDAY WEEKLY RECAP. Summarize the entire week in precious metals: key price moves day by day, biggest stories, COMEX activity, and what shifted for stackers this week. End with what to watch next week.',
    weekly_preview: 'This is the MONDAY WEEKLY PREVIEW. Look ahead at the week: scheduled economic data releases, Fed speakers, geopolitical developments, and technical levels to watch for gold and silver. Frame this as what stackers should have on their radar this week.',
    monthly_recap: 'This is the MONTH-END REVIEW. Summarize the entire month in precious metals: opening vs closing prices, percentage changes, biggest stories and themes, COMEX trends, central bank activity, and how the month shaped up for stackers. Provide monthly context for people who already hold metal, without telling them to buy or sell.',
    yearly_recap: 'This is the YEAR-END REVIEW. Summarize the entire year in precious metals: January opening vs December closing prices for gold, silver, platinum, and palladium. Percentage changes for the year. The biggest stories, themes, and turning points. COMEX trends across the year. Central bank buying patterns. How the gold-silver ratio evolved. What the year meant for people who held metal through it. Frame this as the definitive year-end retrospective for precious metals stackers.'
  };
  const preamble = preambleMap[timeOfDay] || '';
  const userMessage = `${preamble ? preamble + '\n\n' : ''}Write today's Stack Signal for ${today}.\n\nToday's articles (${recentArticles.length}):\n\n${articleSummaries}`;

  try {
    // Room for thinking plus the longer recap editions. A cut-off reply is
    // invalid JSON and loses the day's brief.
    const raw = await callClaude(systemPrompt, userMessage, { maxTokens: 8000 });
    const parsed = parseJsonObject(raw);
    logTakeBreaks('Stack Signal', `${parsed.one_liner || ''}\n${parsed.commentary || ''}`);

    // Generate hero image for the daily signal (subject to daily DALL-E cap)
    let imageUrl = null;
    let imagePrompt = null;
    if (USE_DALLE) {
      const { allowed: canGenImg, count: imgCount } = await canGenerateImage();
      if (canGenImg) {
        try {
          console.log(`[Stack Signal] DALL-E daily count: ${imgCount}/${MAX_DAILY_IMAGES} — generating synthesis image`);
          imagePrompt = `Editorial illustration for "The Stack Signal" daily precious metals intelligence brief. Gold and silver bars with financial data overlays, moody cinematic lighting, newspaper editorial style. No text or watermarks.`;
          const tempUrl = await generateImage(imagePrompt, { size: '1792x1024' });
          await incrementImageCount();

          const imageResp = await axios.get(tempUrl, { responseType: 'arraybuffer', timeout: 30000 });
          const buffer = Buffer.from(imageResp.data);
          const fileName = `stack-signal-${new Date().toISOString().split('T')[0]}.png`;

          const { error: uploadError } = await supabase.storage
            .from('stack-signal-images')
            .upload(fileName, buffer, { contentType: 'image/png', upsert: true });

          if (!uploadError) {
            const { data: publicUrl } = supabase.storage
              .from('stack-signal-images')
              .getPublicUrl(fileName);
            imageUrl = publicUrl.publicUrl;
          } else {
            imageUrl = tempUrl;
          }
        } catch (imgErr) {
          console.log(`[Stack Signal] Image generation failed: ${imgErr.message}`);
        }
      } else {
        console.log(`[Stack Signal] DALL-E daily cap reached (${imgCount}/${MAX_DAILY_IMAGES}) — skipping synthesis image`);
      }
    } else {
      // Pool mode: assign existing image
      imageUrl = await assignExistingImage({ category: 'macro' });
      if (imageUrl) {
        console.log('[Stack Signal] Assigned image from pool for daily synthesis');
      }
    }

    if (!imageUrl) {
      try {
        let { data: poolImages } = await supabase
          .from('stack_signal_articles')
          .select('image_url')
          .eq('category', 'macro')
          .not('image_url', 'is', null)
          .limit(50);

        if (!poolImages || poolImages.length === 0) {
          const fallback = await supabase
            .from('stack_signal_articles')
            .select('image_url')
            .not('image_url', 'is', null)
            .limit(50);
          poolImages = fallback.data;
        }

        if (poolImages && poolImages.length > 0) {
          imageUrl = poolImages[Math.floor(Math.random() * poolImages.length)].image_url;
          console.log('[Stack Signal] Assigned fallback pool image to daily digest');
        }
      } catch (err) {
        console.error('[Stack Signal] Fallback image failed:', err.message);
      }
    }

    // Save as stack signal article
    const dateStr = new Date().toISOString().split('T')[0];
    const titleMap = {
      morning: 'The Stack Signal',
      evening: 'Evening Signal',
      weekly_recap: 'Weekly Recap',
      weekly_preview: 'The Week Ahead',
      monthly_recap: 'Monthly Review',
      yearly_recap: 'Year in Review'
    };
    const titlePrefix = titleMap[timeOfDay] || 'The Stack Signal';
    const slugPrefixMap = {
      morning: 'the-stack-signal',
      evening: 'evening-signal',
      weekly_recap: 'weekly-recap',
      weekly_preview: 'week-ahead',
      monthly_recap: 'monthly-review',
      yearly_recap: 'year-in-review'
    };
    const slug = `${slugPrefixMap[timeOfDay] || 'the-stack-signal'}-${dateStr}`;
    const row = {
      slug,
      title: signalTitle(titlePrefix, today),
      troy_commentary: parsed.commentary || '',
      troy_one_liner: parsed.one_liner || '',
      category: 'macro',
      sources: [...new Map(
        recentArticles
          .flatMap(a => a.sources || [])
          .filter(s => s && s.name)
          .map(s => [s.name, s])
      ).values()],
      image_url: imageUrl,
      image_prompt: imagePrompt,
      gold_price_at_publish: prices.gold || null,
      silver_price_at_publish: prices.silver || null,
      relevance_score: 100,
      // Editorial synthesis — curated, not algorithmically scored. Always high-signal.
      signal_score: 95,
      urgent: true,
      is_stack_signal: true,
      published_at: new Date().toISOString(),
    };

    const { error: saveError } = await supabase
      .from('stack_signal_articles')
      .upsert(row, { onConflict: 'slug' });

    if (saveError) {
      console.log(`[Stack Signal] Save failed: ${saveError.message}`);
      return null;
    }

    console.log(`[Stack Signal] Daily synthesis saved: "${row.title}"`);
    return row;
  } catch (err) {
    console.log(`[Stack Signal] Synthesis failed: ${err.message}`);
    return null;
  }
}

// ============================================
// ORCHESTRATOR
// ============================================

/**
 * Claude daily synthesis editorial.
 *
 * Runs opportunistically from the Stack Signal pipeline. Gathers today's
 * saved feed articles (is_stack_signal=false) and synthesizes them into a
 * single long-form editorial via Claude Sonnet. Deduped by date — only
 * one synthesis per day (EST). Requires >= 3 feed articles for the day.
 * The synthesis is saved with is_stack_signal=true and category='synthesis'.
 */
async function generateClaudeDailySynthesis() {
  // America/New_York date boundary
  const todayEST = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const startOfDayUTC = new Date(`${todayEST}T00:00:00-05:00`).toISOString();

  // Dedup: check if a Claude synthesis already exists for today
  const { data: existing } = await supabase
    .from('stack_signal_articles')
    .select('id')
    .eq('is_stack_signal', true)
    .eq('category', 'synthesis')
    .gte('published_at', startOfDayUTC)
    .limit(1);

  if (existing && existing.length > 0) {
    console.log('[Claude Synthesis] Already generated for today — skipping');
    return null;
  }

  // Fetch today's feed articles (Gemini Flash output)
  const { data: todayArticles, error: fetchErr } = await supabase
    .from('stack_signal_articles')
    .select('id, title, troy_commentary, troy_one_liner, category, sources, relevance_score')
    .eq('is_stack_signal', false)
    .gte('published_at', startOfDayUTC)
    .order('relevance_score', { ascending: false });

  if (fetchErr) {
    console.log(`[Claude Synthesis] Fetch error: ${fetchErr.message}`);
    return null;
  }

  if (!todayArticles || todayArticles.length < 3) {
    console.log(`[Claude Synthesis] Only ${todayArticles?.length || 0} feed articles today — need 3+, skipping`);
    return null;
  }

  console.log(`[Claude Synthesis] Synthesizing ${todayArticles.length} feed articles via Claude Sonnet`);

  // Inject community intelligence into the synthesis angle
  let synthesisIntel = '';
  try {
    const intel = await getTopIntelligence(5);
    if (intel) synthesisIntel = `\n\nCommunity discussions today:\n${intel}`;
  } catch { /* non-fatal */ }

  // Build a synthetic cluster from today's feed articles to match writeSynthesisArticle's signature
  const pseudoCluster = {
    theme: `Daily Stack Signal Editorial — ${todayEST}`,
    suggested_angle: `Synthesize the key themes across today's market coverage into a cohesive editorial for physical metal holders. Connect the dots between individual stories and reveal the larger pattern.${synthesisIntel}`,
    importance: Math.max(...todayArticles.map(a => a.relevance_score || 50)),
    category: 'synthesis',
    articles: todayArticles.map(a => ({
      source: 'Stack Signal Feed',
      title: a.title,
      description: a.troy_commentary,
      link: null,
    })),
  };

  const prices = getCachedPrices();
  let articleText;
  try {
    articleText = await writeSynthesisArticle(pseudoCluster, prices);
  } catch (err) {
    console.log(`[Claude Synthesis] Claude error: ${err.message}`);
    return null;
  }

  if (!articleText || articleText.length < 2500) {
    console.log(`[Claude Synthesis] Output too short: ${articleText?.length || 0} chars`);
    return null;
  }
  logTakeBreaks('Claude Synthesis', articleText);

  // Generate one-liner via existing helper
  let oneLiner;
  try {
    const metadata = await generateArticleMetadata(pseudoCluster, articleText);
    oneLiner = metadata.troy_one_liner;
  } catch (err) {
    oneLiner = `Today's market synthesis: ${todayEST}`;
  }

  // Distinct title that won't match any feed article
  const prettyDate = new Date(`${todayEST}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'long', day: 'numeric', year: 'numeric' });
  const title = `The Stack Signal: ${prettyDate}`;
  const slug = generateSlug(title);

  // Generate tweet from the synthesis commentary
  const synthesisTweet = await generateTweetText(title, articleText);

  const { data: saved, error: saveErr } = await supabase
    .from('stack_signal_articles')
    .insert({
      slug,
      title,
      troy_commentary: articleText,
      troy_one_liner: oneLiner,
      tweet_text: synthesisTweet,
      category: 'synthesis',
      sources: todayArticles.map(a => ({ name: 'Stack Signal Feed', url: null, title: a.title })),
      image_url: null,
      relevance_score: 95,
      // Editorial synthesis — curated, not algorithmically scored. Always high-signal.
      signal_score: 95,
      urgent: true,
      is_stack_signal: true,
      published_at: new Date().toISOString(),
      gold_price_at_publish: prices?.gold || null,
      silver_price_at_publish: prices?.silver || null,
    })
    .select()
    .single();

  if (saveErr) {
    console.error(`[Claude Synthesis] Save error: ${saveErr.message}`);
    return null;
  }

  console.log(`[Claude Synthesis] Saved: "${title}" (${articleText.length} chars, ${todayArticles.length} source articles)`);

  // Enqueue tweet for scheduled posting
  if (X_DISTRIBUTION_ENABLED && synthesisTweet) {
    try {
      await enqueueTweet({ id: saved?.id, slug, title, tweet_text: synthesisTweet, signal_score: 95 });
    } catch (queueErr) {
      console.log(`[Claude Synthesis] Queue error (non-fatal): ${queueErr.message}`);
    }
  }

  return saved;
}

/**
 * Run the full Stack Signal v2 pipeline.
 *
 * Runs only when one of the day's slots is open (see slotsOpenAt).
 * Phase 0: Fetch RSS feeds, setting aside stories already covered
 * Phase 1: Score articles individually (Gemini Flash)
 * Phase 2: Cluster scored articles by theme against the last 24 hours (Gemini Flash)
 * Phase 3: Write one feed article for the top new cluster (Gemini Flash — writeFeedReaction)
 * Phase 4: Generate images (DALL-E 3 / pool)
 * Phase 5: Save feed articles to database
 * Phase 6: Push notification for top article
 */
// One run at a time in this process. A run takes a minute or two, but a slow
// model call could still be going when the next 15-minute tick starts, and
// both runs would see the same open slot and write an article each. Like the
// daily brief and the podcast, the crons assume a single API instance.
let pipelineRunning = false;

async function runStackSignalPipeline() {
  if (pipelineRunning) {
    console.log('[Pipeline] The previous run is still going, skipping this tick');
    return { articles: 0, scored: 0, clusters: 0, synthesized: 0, saved: 0, skipped: true };
  }
  pipelineRunning = true;
  try {
    return await runPipelineOnce();
  } finally {
    pipelineRunning = false;
  }
}

async function runPipelineOnce() {
  const startTime = Date.now();
  console.log(`\n${'━'.repeat(50)}`);
  console.log(`  Stack Signal v2 Pipeline — ${new Date().toISOString()}`);
  console.log(`${'━'.repeat(50)}`);

  try {
    // Check the day's open slots before any fetch or Gemini call. Scoring and
    // clustering used to run every 15 minutes and get thrown away once the
    // day's articles were written.
    const now = new Date();
    const today = now.toISOString().split('T')[0];
    const { count: commentaryToday } = await getCommentaryCount();
    const open = slotsOpenAt(now);

    if (commentaryToday >= open) {
      const why = commentaryToday >= DAILY_CAP ? 'Daily synthesis cap reached' : 'Next slot not open yet';
      console.log(`[Pipeline] ${why}: ${commentaryToday} written, ${open}/${DAILY_CAP} open (${today}), skipping before fetch`);
      return { articles: 0, scored: 0, clusters: 0, synthesized: 0, saved: 0, skipped: true };
    }

    const recentFeed = await getRecentFeed();
    const lastAt = recentFeed.length ? Date.parse(recentFeed[0].published_at) : NaN;
    if (now.getTime() - lastAt < MIN_GAP_MS) {
      console.log(`[Pipeline] Last feed article went out at ${recentFeed[0].published_at}, under 90 minutes ago, skipping before fetch`);
      return { articles: 0, scored: 0, clusters: 0, synthesized: 0, saved: 0, skipped: true };
    }

    // Phase 0: Fetch RSS articles, drop ones a run already passed on, filter by signal score
    console.log('\n[Pipeline] Phase 0: Fetching RSS feeds...');
    const { links: passed } = await readPassedLinks(now.getTime());
    const fetched = await fetchNewArticles();
    const rawArticles = fetched.filter(a => !passed[a.link]);
    if (rawArticles.length < fetched.length) {
      console.log(`[Pipeline] Left out ${fetched.length - rawArticles.length} articles an earlier run passed on`);
    }

    if (!rawArticles.length) {
      console.log('[Pipeline] No new articles found. Pipeline complete.');
      return { articles: 0, scored: 0, clusters: 0, synthesized: 0, saved: 0 };
    }

    // Filter by signal score (>= 50) and cap at 5 per run
    const signalFiltered = rawArticles.filter(a => (a.signal_score || 0) >= 50);
    const urgent = signalFiltered.filter(a => (a.signal_score || 0) >= 90);
    if (urgent.length > 0) {
      console.log(`[Pipeline] 🚨 ${urgent.length} urgent articles (score >= 90): ${urgent.map(a => a.title.substring(0, 50)).join(', ')}`);
    }
    const articlesToProcess = signalFiltered.slice(0, 5);
    console.log(`[Pipeline] Signal filter: ${rawArticles.length} raw → ${signalFiltered.length} passing (>=50) → ${articlesToProcess.length} to process (max 5)`);

    if (!articlesToProcess.length) {
      console.log('[Pipeline] No articles passed signal threshold. Pipeline complete.');
      return { articles: rawArticles.length, scored: 0, clusters: 0, synthesized: 0, saved: 0 };
    }

    // The fetch only checks the last week of articles, and a feed can re-date
    // an old item so it looks new. Look up the ones headed for scoring across
    // the whole table and drop any already written up. They sit out a day like
    // other passed links, and nothing takes their place this run. Only these
    // few get looked up, so it stays cheap. A failed lookup stops the run,
    // since scoring blind could repeat a story.
    let written;
    try {
      written = await findWrittenLinks(articlesToProcess.map(a => a.link));
    } catch (err) {
      console.log(`[Pipeline] ${err.message}, stopping before scoring`);
      return { articles: rawArticles.length, scored: 0, clusters: 0, synthesized: 0, saved: 0 };
    }

    const toScore = articlesToProcess.filter(a => !written.has(a.link));
    if (written.size) {
      console.log(`[Pipeline] Left out ${articlesToProcess.length - toScore.length} articles already written up, they sit out a day`);
      await rememberPassedLinks([...written], now);
    }

    if (!toScore.length) {
      console.log('[Pipeline] Every article headed for scoring was already written up. Pipeline complete.');
      return { articles: rawArticles.length, scored: 0, clusters: 0, synthesized: 0, saved: 0 };
    }

    // Phase 1: Score with Gemini (detailed scoring on the filtered set)
    console.log('\n[Pipeline] Phase 1: Scoring articles...');
    const scoredArticles = await scoreArticles(toScore);

    // Phase 2: Cluster by theme, against what the feed ran in the last 24 hours
    console.log('\n[Pipeline] Phase 2: Clustering articles by theme...');
    const recentTitles = recentFeed.map(r => r.title);
    const clusters = await clusterArticles(scoredArticles, { recentTitles });

    if (clusters === null) {
      await rememberPassedLinks(scoredArticles.map(a => a.link), now, RETRY_TTL_MS);
      return { articles: rawArticles.length, scored: scoredArticles.length, clusters: 0, covered: 0, synthesized: 0, saved: 0 };
    }

    const covered = clusters.filter(c => c.already_covered);
    const fresh = clusters.filter(c => !c.already_covered);
    console.log(`[Pipeline] ${clusters.length} clusters identified, ${covered.length} already covered`);

    // Everything this run passed on sits out for a day: stories already
    // covered, articles scored under 50, and articles no cluster used. Without
    // that, the same five headlines come back every 15 minutes and newer
    // stories never get scored. Fresh clusters that missed this run's slot
    // stay in play for the next one.
    const inFresh = new Set(fresh.flatMap(c => c.articles.map(a => a.link)));
    await rememberPassedLinks(scoredArticles.map(a => a.link).filter(link => !inFresh.has(link)), now);

    // Phase 3: Write synthesis articles (one per run, while a slot is open).
    // A draft that comes back empty or short, or whose call fails, hands the
    // slot to the next fresh cluster, up to MAX_DRAFTS_PER_RUN drafts, and its
    // cluster sits out for an hour. Otherwise the top cluster could take every
    // run's slot and fail each time while the stories behind it never got a turn.
    const wanted = Math.min(open - commentaryToday, MAX_PER_RUN);

    console.log(`\n[Pipeline] Phase 3: Writing ${wanted} synthesis article from ${fresh.length} fresh clusters (${commentaryToday} already today, ${open}/${DAILY_CAP} open)...`);

    const prices = getCachedPrices();
    const synthesizedArticles = [];
    let drafts = 0;

    for (const cluster of fresh) {
      if (synthesizedArticles.length >= wanted) break;
      if (drafts >= MAX_DRAFTS_PER_RUN) {
        console.log(`[Synthesis] ${drafts} drafts thrown away this run, stopping until the next one`);
        break;
      }

      // Re-check the open slots before each article
      const { count: currentCount } = await getCommentaryCount();
      if (currentCount >= slotsOpenAt(new Date())) {
        console.log(`[Synthesis] No open slot: ${currentCount}/${DAILY_CAP} written — stopping`);
        break;
      }

      drafts += 1;
      console.log(`[Synthesis] Draft ${drafts}/${MAX_DRAFTS_PER_RUN}: "${cluster.theme.slice(0, 50)}" (${cluster.articles.length} sources, importance: ${cluster.importance})`);

      // A draft call that fails, like a timeout, a quota error or a dropped
      // connection, is handled like an empty draft. Left to throw, it would end
      // the run before the cluster was set aside, and the next tick would draft
      // the same cluster first again.
      let articleText = null;
      let callError = null;
      try {
        articleText = await writeFeedReaction(cluster, prices);
      } catch (err) {
        callError = err?.message || String(err);
      }
      const breaks = findTakeBreaks(articleText);
      if (!articleText || articleText.length < MIN_ARTICLE_CHARS || breaks.length) {
        const why = callError ? `the draft call failed (${callError})`
          : !articleText ? 'no output from the model'
          : articleText.length < MIN_ARTICLE_CHARS ? `${articleText.length} chars, under ${MIN_ARTICLE_CHARS}`
          : `it broke the take rules (${breaks.join(', ')})`;
        console.log(`[Synthesis] Skipped "${cluster.theme.slice(0, 50)}": ${why}. The slot stays open and its articles sit out an hour`);
        await rememberPassedLinks(cluster.articles.map(a => a.link), now, RETRY_TTL_MS);
        continue;
      }

      const metadata = await generateArticleMetadata(cluster, articleText);
      const newCount = await incrementCommentaryCount();

      // Generate tweet from the just-written commentary
      const tweetText = await generateTweetText(metadata.title, articleText);

      // MAX (not avg) so a breaking source isn't diluted by follow-on rehashes.
      const maxSourceScore = Math.max(
        0,
        ...cluster.articles.map(a => a.signal_score || 0),
      );

      const article = {
        ...metadata,
        troy_commentary: articleText,
        tweet_text: tweetText,
        slug: generateSlug(metadata.title),
        signal_score: maxSourceScore,
      };

      synthesizedArticles.push(article);

      const paragraphs = articleText.split('\n\n').filter(p => p.trim().length > 0);
      console.log(`[Synthesis] Done: "${cluster.theme.slice(0, 50)}" — ${articleText.length} chars, ${paragraphs.length} paragraphs (daily: ${newCount}/${DAILY_CAP})`);

      // Small delay between Claude calls
      await new Promise(r => setTimeout(r, 500));
    }

    if (!synthesizedArticles.length) {
      console.log('[Pipeline] No synthesis articles generated');
      return { articles: rawArticles.length, scored: scoredArticles.length, clusters: clusters.length, covered: covered.length, synthesized: 0, saved: 0 };
    }

    // Phase 4: Images
    console.log(`\n[Pipeline] Phase 4: Generating images for ${synthesizedArticles.length} articles...`);
    const withImages = await generateArticleImages(synthesizedArticles);

    // Phase 5: Save
    console.log('\n[Pipeline] Phase 5: Saving to database...');
    const saved = await saveArticles(withImages);

    // Phase 6: Push notification for the HIGHEST-scoring article only (1 per cycle)
    console.log('\n[Pipeline] Phase 6: Checking for breaking news push...');
    try {
      const { maybePushStackSignalAlert } = require('./stack-signal-push');
      const pushCandidates = withImages
        .filter(a => (a.relevance_score || 0) >= 85)
        .sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));

      if (pushCandidates.length > 0) {
        const top = pushCandidates[0];
        console.log(`[Pipeline] Top article for push: score=${top.relevance_score}, "${top.title?.slice(0, 50)}" (${pushCandidates.length} candidates)`);
        await maybePushStackSignalAlert({
          slug: top.slug || generateSlug(top.title),
          title: top.title,
          relevance_score: top.relevance_score,
          troy_one_liner: top.troy_one_liner,
          troy_commentary: top.troy_commentary,
        });
      } else {
        console.log('[Pipeline] No articles scored 85+ for push');
      }
    } catch (err) {
      console.log(`[Pipeline] Push phase error: ${err.message}`);
    }

    // Phase 7 used to have Claude write a third daily editorial from the feed.
    // It couldn't save, since 'synthesis' isn't an allowed category on
    // stack_signal_articles, so each night paid for up to three Sonnet drafts
    // that were thrown away. The 6:15 AM flagship and the weekday evening
    // edition already cover the day, so the call is off.
    // generateClaudeDailySynthesis stays exported for a manual run.

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n${'━'.repeat(50)}`);
    console.log(`  Pipeline Complete`);
    console.log(`  RSS: ${rawArticles.length} fetched, ${scoredArticles.length} scored`);
    console.log(`  Clusters: ${clusters.length} identified, ${synthesizedArticles.length} written`);
    console.log(`  Saved: ${saved} | Runtime: ${elapsed}s`);
    console.log(`${'━'.repeat(50)}\n`);

    return { articles: rawArticles.length, scored: scoredArticles.length, clusters: clusters.length, covered: covered.length, synthesized: synthesizedArticles.length, saved };
  } catch (err) {
    console.error(`[Pipeline] Fatal error: ${err.message}`);
    return { articles: 0, scored: 0, clusters: 0, synthesized: 0, saved: 0, error: err.message };
  }
}

module.exports = {
  safeTheme,
  slotsOpenAt,
  scoreArticles,
  clusterArticles,
  writeSynthesisArticle,
  writeFeedReaction,
  generateClaudeDailySynthesis,
  generateArticleImages,
  saveArticles,
  generateStackSignal,
  runStackSignalPipeline,
  generateTweetText,
  sanitizeTweetText,
  signalTitle,
  parseJsonObject,
  generateArticleMetadata,
  findWrittenLinks,
};
