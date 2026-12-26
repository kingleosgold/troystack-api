// Latest uploads for a channel from YouTube's public Atom feed. The feed is
// free, where search.list costs 100 quota units a call, and at 14 channels
// every 4 hours that would spend 8,400 of a key's 10,000 daily units.

const axios = require('axios');
const { XMLParser } = require('fast-xml-parser');

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false });

function feedUrl(channelId) {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
}

// Returns [{ videoId, title }] newest first, at most `limit`.
function parseChannelFeed(xml, limit = 3) {
  if (typeof xml !== 'string' || !xml.trim()) return [];
  let doc;
  try {
    doc = parser.parse(xml);
  } catch {
    return [];
  }
  let entries = doc && doc.feed && doc.feed.entry;
  if (!entries) return [];
  if (!Array.isArray(entries)) entries = [entries];
  const out = [];
  for (const e of entries) {
    const videoId = e && e['yt:videoId'];
    if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) continue;
    out.push({ videoId, title: e.title == null ? '' : String(e.title) });
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchLatestVideos(channelId, limit = 3, http = axios) {
  const { data } = await http.get(feedUrl(channelId), { timeout: 10000, responseType: 'text' });
  return parseChannelFeed(data, limit);
}

// YouTube answers a captcha page once an IP sends too many transcript calls.
function isRateLimited(err) {
  if (err && err.response && err.response.status === 429) return true;
  return /too many requests|captcha/i.test((err && err.message) || '');
}

module.exports = { feedUrl, parseChannelFeed, fetchLatestVideos, isRateLimited };
