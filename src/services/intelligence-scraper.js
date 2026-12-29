/**
 * Intelligence Scraper — monitors YouTube, X (Twitter), and Reddit for
 * precious metals community discussions. Extracts claims, price targets,
 * sentiment, and key figures via Gemini Flash. Saves to troy_intelligence
 * table for injection into Troy's system prompt and Stack Signal articles.
 *
 * Crons (configured in index.js):
 *   YouTube: every 4 hours
 *   Twitter: every 2 hours
 *   Reddit:  every 3 hours
 */

const axios = require('axios');
const supabase = require('../lib/supabase');
const { callGemini, MODELS } = require('./ai-router');
const { loadYoutubeTranscript } = require('./youtube-transcript-loader');
const { fetchLatestVideos, isRateLimited } = require('./youtube-feed');

// ============================================
// CHANNEL / ACCOUNT / SUBREDDIT LISTS
// ============================================

// Each id answered 200 on the uploads feed with recent metals or markets
// uploads on 12/29/2026. Wall Street Silver and The Asian Guy are gone since
// no channel of theirs could be confirmed. The Metals Insights' feed has no
// uploads, and Promethean's channel turned to politics. Company channels
// carry the channel's own name, since guests speak on them too.
const YOUTUBE_CHANNELS = [
  { name: 'Arcadia Economics', id: 'UC0xbkSGGxkI4AVp0BQRjnAA' },
  { name: 'Zang International', id: 'UCvONE8y1nZarMAnZM-2ojfA' },
  { name: 'Mike Maloney', id: 'UCThv5tYUVaG4ZPA3p6EXZbQ' },
  { name: 'Kitco News', id: 'UC9ijza42jVR3T6b8bColgvg' },
  { name: 'Peter Schiff', id: 'UCIjuLiLHdFxYtFmWlbTGQRQ' },
  { name: 'The Rich Dad Channel', id: 'UCuifm5ns5SRG8LZJ6gCfKyw' },
  { name: 'Miles Franklin Media', id: 'UC_EzgYSqu4a6-Po65FxAoKg' },
  { name: 'Rule Investment Media', id: 'UCLReD7YczIpNz-gDIVF1hdQ' },
  { name: 'Silver Dragons', id: 'UCucqfNRyBkieAop_LDUqHEg' },
  { name: 'Silver Slayer', id: 'UCHSk08tGQasDxb-PpYPowVg' },
];

const TWITTER_ACCOUNTS = [
  'DaveHcontrarian', 'PeterSchiff', 'KingWorldNews', 'silverguru22',
  'GoldTelegraph', 'WallStreetSilv', 'RobertKiyosaki', 'KeithNeumeyer',
  'SchiffGold', 'SilverSqueeze',
];

const REDDIT_SUBREDDITS = ['WallStreetSilver', 'Gold', 'Silverbugs', 'PreciousMetals'];

// ============================================
// GEMINI EXTRACTION PROMPT
// ============================================

// The prompt lives in its own file so the Gemini probe can send it too.
const { EXTRACTION_PROMPT } = require('./extraction-prompt');

/**
 * Parse Gemini JSON extraction response with fallback.
 */
function parseExtraction(raw) {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*\n?/g, '').replace(/\n?```\s*$/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
  } catch { /* fall through */ }
  return { claims: [], price_targets: [], key_figures: [], sentiment: 'neutral', topics: [], summary: '' };
}

/**
 * Check if a source_url already exists in troy_intelligence (dedup).
 */
async function alreadyProcessed(sourceUrl) {
  const { data } = await supabase
    .from('troy_intelligence')
    .select('id')
    .eq('source_url', sourceUrl)
    .limit(1);
  return data && data.length > 0;
}

// Posts Gemini calls not relevant aren't saved, so alreadyProcessed can't see
// them, and a post that stays on a hot list went back to Gemini every run.
// Remember them for the life of the process instead. The cap keeps memory flat.
const SKIPPED_LIMIT = 5000;
const skippedUrls = new Set();

function rememberSkipped(sourceUrl) {
  if (skippedUrls.size >= SKIPPED_LIMIT) {
    skippedUrls.delete(skippedUrls.values().next().value);
  }
  skippedUrls.add(sourceUrl);
}

// A YouTube video can lack captions for a while after upload, and the
// library reports a 429 or a consent page the same way. So a video without
// a usable transcript is retried after a day instead of skipped for good.
const YT_RETRY_MS = 24 * 3600 * 1000;
const ytSkipped = new Map(); // video URL -> time it was skipped

function ytRecentlySkipped(videoUrl, now = Date.now()) {
  const at = ytSkipped.get(videoUrl);
  if (at === undefined) return false;
  if (now - at < YT_RETRY_MS) return true;
  ytSkipped.delete(videoUrl);
  return false;
}

function ytRememberSkipped(videoUrl, now = Date.now()) {
  ytSkipped.delete(videoUrl);
  if (ytSkipped.size >= SKIPPED_LIMIT) {
    ytSkipped.delete(ytSkipped.keys().next().value);
  }
  ytSkipped.set(videoUrl, now);
}

/**
 * Save extracted intelligence to the troy_intelligence table.
 */
async function saveIntelligence(entry) {
  const { error } = await supabase.from('troy_intelligence').insert(entry);
  if (error) console.error(`[Intelligence] Save error: ${error.message}`);
}

// ============================================
// YOUTUBE SCRAPER
// ============================================

async function scrapeYouTubeChannels() {
  // The feed needs no key, but the key being set stays the switch that turns
  // this scraper on, as it was before.
  if (!process.env.YOUTUBE_API_KEY) {
    console.log('📡 [Intelligence Scraper] YouTube API key not configured, skipping');
    return { scraped: 0, errors: 0 };
  }

  const YoutubeTranscript = await loadYoutubeTranscript();
  let scraped = 0;
  let errors = 0;

  let rateLimited = false;

  for (const channel of YOUTUBE_CHANNELS) {
    if (rateLimited) break;
    try {
      // Latest uploads from the channel's free feed, so no API quota is spent
      const videos = await fetchLatestVideos(channel.id, 3);

      for (const { videoId, title } of videos) {
        const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
        if (ytRecentlySkipped(videoUrl) || await alreadyProcessed(videoUrl)) continue;

        try {
          // Fetch auto-generated transcript
          const segments = await YoutubeTranscript.fetchTranscript(videoId);
          const transcript = segments.map(s => s.text).join(' ').substring(0, 3000);

          if (transcript.length < 50) { ytRememberSkipped(videoUrl); continue; } // too short to be useful

          // Extract via Gemini
          const raw = await callGemini(MODELS.flash, EXTRACTION_PROMPT,
            `Source: ${channel.name} (YouTube)\nTitle: ${title}\nTranscript:\n${transcript}`,
            { temperature: 0.2, maxOutputTokens: 1024, thinking: false });

          const extracted = parseExtraction(raw);

          await saveIntelligence({
            source_type: 'youtube',
            source_name: channel.name,
            source_url: videoUrl,
            raw_content: transcript,
            extracted_claims: extracted.claims || [],
            key_figures: extracted.key_figures || [],
            sentiment: extracted.sentiment || 'neutral',
            relevance_score: extracted.claims.length > 0 ? 70 : 30,
            topics: extracted.topics || [],
            processed: true,
          });

          scraped++;
          console.log(`📡 [YouTube] Processed: "${title.substring(0, 50)}" (${channel.name})`);
        } catch (vidErr) {
          if (isRateLimited(vidErr)) {
            // Stop the run so the IP isn't pushed further into a captcha wall
            console.error(`📡 [YouTube] Rate limited, stopping this run`);
            errors++;
            rateLimited = true;
            break;
          }
          // Transcript not available is common, so don't log it as an error
          if (vidErr.message?.includes('Transcript')) {
            console.log(`📡 [YouTube] No transcript: ${videoId} (${channel.name})`);
            ytRememberSkipped(videoUrl);
          } else {
            console.error(`📡 [YouTube] Video error ${videoId}: ${vidErr.message}`);
            errors++;
          }
        }

        // Rate limit: 1 second between videos
        await new Promise(r => setTimeout(r, 1000));
      }
    } catch (chErr) {
      console.error(`📡 [YouTube] Channel error (${channel.name}): ${chErr.message}`);
      errors++;
      if (isRateLimited(chErr)) rateLimited = true;
    }
  }

  console.log(`📡 [YouTube] Done: ${scraped} scraped, ${errors} errors`);
  return { scraped, errors };
}

// ============================================
// TWITTER SCRAPER
// ============================================

async function scrapeTwitterAccounts() {
  // Lazy require to avoid circular dependency
  const { getClient } = require('./auto-tweet');
  const twitter = getClient();

  if (!twitter) {
    console.log('📡 [Intelligence Scraper] X credentials not configured, skipping Twitter');
    return { scraped: 0, errors: 0 };
  }

  let scraped = 0;
  let errors = 0;

  for (const handle of TWITTER_ACCOUNTS) {
    try {
      // Get user ID by username
      const user = await twitter.v2.userByUsername(handle);
      if (!user?.data?.id) {
        console.log(`📡 [Twitter] User not found: @${handle}`);
        continue;
      }

      // Get last 5 tweets
      const timeline = await twitter.v2.userTimeline(user.data.id, {
        max_results: 5,
        'tweet.fields': 'created_at,text',
        exclude: 'retweets,replies',
      });

      for (const tweet of (timeline.data?.data || [])) {
        const tweetUrl = `https://x.com/${handle}/status/${tweet.id}`;
        if (skippedUrls.has(tweetUrl) || await alreadyProcessed(tweetUrl)) continue;

        // Extract via Gemini
        const raw = await callGemini(MODELS.flash, EXTRACTION_PROMPT,
          `Source: @${handle} (X/Twitter)\nTweet: ${tweet.text}`,
          { temperature: 0.2, maxOutputTokens: 512, thinking: false });

        const extracted = parseExtraction(raw);

        // Skip if not relevant to precious metals, and don't ask again
        if (extracted.summary?.includes('Not relevant')) {
          rememberSkipped(tweetUrl);
          continue;
        }

        await saveIntelligence({
          source_type: 'twitter',
          source_name: `@${handle}`,
          source_url: tweetUrl,
          raw_content: tweet.text,
          extracted_claims: extracted.claims || [],
          key_figures: extracted.key_figures || [],
          sentiment: extracted.sentiment || 'neutral',
          relevance_score: extracted.claims.length > 0 ? 60 : 20,
          topics: extracted.topics || [],
          processed: true,
        });

        scraped++;
      }

      // Rate limit between accounts
      await new Promise(r => setTimeout(r, 1000));
    } catch (accErr) {
      console.error(`📡 [Twitter] Error for @${handle}: ${accErr.message}`);
      errors++;
    }
  }

  console.log(`📡 [Twitter] Done: ${scraped} scraped, ${errors} errors`);
  return { scraped, errors };
}

// ============================================
// REDDIT SCRAPER
// ============================================

async function scrapeReddit() {
  let scraped = 0;
  let errors = 0;

  for (const sub of REDDIT_SUBREDDITS) {
    try {
      const url = `https://www.reddit.com/r/${sub}/hot.json?limit=10`;
      const resp = await axios.get(url, {
        headers: { 'User-Agent': 'TroyStack/1.0 (precious metals intelligence; contact support@troystack.com)' },
        timeout: 10000,
        validateStatus: () => true,
      });

      if (resp.status !== 200) {
        console.log(`📡 [Intelligence Scraper] Reddit error for r/${sub}: ${resp.status} ${typeof resp.data === 'string' ? resp.data.substring(0, 200) : ''}`);
        errors++;
        continue;
      }

      const data = resp.data;

      const posts = data?.data?.children || [];

      for (const post of posts) {
        const d = post.data;
        if (!d || d.stickied) continue; // skip stickied posts

        const postUrl = `https://reddit.com${d.permalink}`;
        if (skippedUrls.has(postUrl) || await alreadyProcessed(postUrl)) continue;

        const postContent = `${d.title}\n\n${(d.selftext || '').substring(0, 500)}`;
        if (postContent.length < 20) continue;

        // Extract via Gemini
        const raw = await callGemini(MODELS.flash, EXTRACTION_PROMPT,
          `Source: r/${sub} (Reddit)\nPost: ${postContent}`,
          { temperature: 0.2, maxOutputTokens: 512, thinking: false });

        const extracted = parseExtraction(raw);

        // Skip if not relevant, and don't ask Gemini about this post again
        if (extracted.summary?.includes('Not relevant')) {
          rememberSkipped(postUrl);
          continue;
        }

        await saveIntelligence({
          source_type: 'reddit',
          source_name: `r/${sub}`,
          source_url: postUrl,
          raw_content: postContent,
          extracted_claims: extracted.claims || [],
          key_figures: extracted.key_figures || [],
          sentiment: extracted.sentiment || 'neutral',
          relevance_score: Math.min(30 + (d.score > 100 ? 20 : 0) + (extracted.claims.length * 10), 90),
          topics: extracted.topics || [],
          processed: true,
        });

        scraped++;
      }

      // Rate limit between subreddits
      await new Promise(r => setTimeout(r, 1500));
    } catch (subErr) {
      console.error(`📡 [Reddit] Error for r/${sub}: ${subErr.message}`);
      errors++;
    }
  }

  console.log(`📡 [Reddit] Done: ${scraped} scraped, ${errors} errors`);
  return { scraped, errors };
}

// ============================================
// INTELLIGENCE QUERY — for injection into Troy prompts
// ============================================

/**
 * Get the top intelligence items from the last 24 hours as a formatted
 * string suitable for injection into Troy's system prompt or Stack Signal context.
 */
async function getTopIntelligence(limit = 10) {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase
    .from('troy_intelligence')
    .select('source_type, source_name, extracted_claims, key_figures, sentiment, topics')
    .gte('created_at', cutoff)
    .order('relevance_score', { ascending: false })
    .limit(limit);

  if (error || !data || data.length === 0) return '';

  const lines = data.map(item => {
    const claims = (item.extracted_claims || []).slice(0, 2).join('; ');
    const figures = (item.key_figures || []).slice(0, 2).map(f => `${f.label}: ${f.value}`).join(', ');
    const parts = [`[${item.source_type}] ${item.source_name} (${item.sentiment})`];
    if (claims) parts.push(claims);
    if (figures) parts.push(figures);
    return '- ' + parts.join(' — ');
  });

  return lines.join('\n');
}

module.exports = {
  scrapeYouTubeChannels,
  scrapeTwitterAccounts,
  scrapeReddit,
  getTopIntelligence,
  _skippedUrls: skippedUrls, // for tests
  _ytRecentlySkipped: ytRecentlySkipped, // for tests
  _ytRememberSkipped: ytRememberSkipped, // for tests
  _ytSkipped: ytSkipped, // for tests
  YOUTUBE_CHANNELS,
  TWITTER_ACCOUNTS,
  REDDIT_SUBREDDITS,
};
