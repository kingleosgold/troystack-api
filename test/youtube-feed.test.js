// The YouTube scraper reads each channel's free Atom feed instead of
// search.list, which spent 100 quota units a call.
//   node --test

const test = require('node:test');
const assert = require('node:assert');

const { feedUrl, parseChannelFeed, fetchLatestVideos, isRateLimited } = require('../src/services/youtube-feed');

const entry = (id, title) => `
  <entry>
    <id>yt:video:${id}</id>
    <yt:videoId>${id}</yt:videoId>
    <yt:channelId>UC7_8-CkHc3QUMqxIyolW9RA</yt:channelId>
    <title>${title}</title>
    <published>2026-12-25T10:00:00+00:00</published>
  </entry>`;

const feed = (...entries) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
  <title>Arcadia Economics</title>
  ${entries.join('')}
</feed>`;

test('builds the public feed URL for a channel', () => {
  assert.strictEqual(feedUrl('UC7_8-CkHc3QUMqxIyolW9RA'),
    'https://www.youtube.com/feeds/videos.xml?channel_id=UC7_8-CkHc3QUMqxIyolW9RA');
});

test('returns the newest videos in feed order, capped at the limit', () => {
  const xml = feed(entry('aaaaaaaaaaa', 'One'), entry('bbbbbbbbbbb', 'Two'),
    entry('ccccccccccc', 'Three'), entry('ddddddddddd', 'Four'));
  assert.deepStrictEqual(parseChannelFeed(xml, 3), [
    { videoId: 'aaaaaaaaaaa', title: 'One' },
    { videoId: 'bbbbbbbbbbb', title: 'Two' },
    { videoId: 'ccccccccccc', title: 'Three' },
  ]);
});

test('reads a feed with a single entry', () => {
  assert.deepStrictEqual(parseChannelFeed(feed(entry('aaaaaaaaaaa', 'Silver at 80')), 3),
    [{ videoId: 'aaaaaaaaaaa', title: 'Silver at 80' }]);
});

test('decodes entities in titles and keeps numeric titles as text', () => {
  const got = parseChannelFeed(feed(entry('aaaaaaaaaaa', 'Gold &amp; Silver'), entry('bbbbbbbbbbb', '2027')), 3);
  assert.strictEqual(got[0].title, 'Gold & Silver');
  assert.strictEqual(got[1].title, '2027');
});

test('keeps titles and ids exactly as written, never as numbers', () => {
  const got = parseChannelFeed(feed(entry('12345678901', '007'), entry('bbbbbbbbbbb', '1.50')), 3);
  assert.deepStrictEqual(got, [
    { videoId: '12345678901', title: '007' },
    { videoId: 'bbbbbbbbbbb', title: '1.50' },
  ]);
});

test('skips entries without a valid video id', () => {
  const xml = feed(entry('short', 'Bad'), entry('aaaaaaaaaaa', 'Good'));
  assert.deepStrictEqual(parseChannelFeed(xml, 3), [{ videoId: 'aaaaaaaaaaa', title: 'Good' }]);
});

test('an empty, broken or entry-less feed gives no videos', () => {
  assert.deepStrictEqual(parseChannelFeed('', 3), []);
  assert.deepStrictEqual(parseChannelFeed(undefined, 3), []);
  assert.deepStrictEqual(parseChannelFeed('<html>not a feed', 3), []);
  assert.deepStrictEqual(parseChannelFeed(feed(), 3), []);
});

test('fetchLatestVideos asks for the feed as text with a timeout', async () => {
  let call;
  const http = { get: async (url, opts) => { call = { url, opts }; return { data: feed(entry('aaaaaaaaaaa', 'One')) }; } };
  const got = await fetchLatestVideos('UCabc', 3, http);
  assert.strictEqual(call.url, feedUrl('UCabc'));
  assert.strictEqual(call.opts.timeout, 10000);
  assert.deepStrictEqual(got, [{ videoId: 'aaaaaaaaaaa', title: 'One' }]);
});

test('a captcha or too-many-requests error counts as rate limited', () => {
  assert.ok(isRateLimited(new Error('[YoutubeTranscript] 🚨 YouTube is receiving too many requests from this IP and now requires solving a captcha to continue')));
  assert.ok(!isRateLimited(new Error('[YoutubeTranscript] 🚨 Transcript is disabled on this video')));
  assert.ok(!isRateLimited(undefined));
  const http429 = new Error('Request failed with status code 429');
  http429.response = { status: 429 };
  assert.ok(isRateLimited(http429));
});

test('the scraper no longer calls search.list', () => {
  const src = require('fs').readFileSync(require.resolve('../src/services/intelligence-scraper.js'), 'utf8');
  assert.ok(!src.includes('youtube/v3/search'));
  assert.ok(src.includes('fetchLatestVideos(channel.id'));
});
