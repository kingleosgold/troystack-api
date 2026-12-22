const axios = require('axios');
const supabase = require('../lib/supabase');

// ============================================
// IN-MEMORY CACHE
// ============================================

const CACHE_TTL_MS = 90 * 1000; // 90 seconds (Yahoo Finance is free, so we poll every 60s)

// For a reading where no price was read from a live source this time.
const NONE_LIVE = Object.freeze({ gold: false, silver: false, platinum: false, palladium: false });

let spotPriceCache = {
  prices: { gold: 5150, silver: 87, platinum: 2170, palladium: 1780 },
  lastUpdated: null,
  // When the prices were last read from a live source, as an ISO string, or
  // null if they never were. lastUpdated moves with every fetch, failed ones
  // too, so it can't say how old the prices are.
  quotedAt: null,
  source: 'static-fallback',
  change: { gold: {}, silver: {}, platinum: {}, palladium: {}, source: 'unavailable' },
  // Which metals' prices the fetch behind these prices read from a live
  // source. The source above is the one gold and silver came from, and a
  // metal left out of it falls back to an older price, whose change against
  // yesterday isn't today's move.
  live: NONE_LIVE,
  marketsClosed: false,
};

let fridayCloseData = null;
// The last trading day's prices from price_log, kept for the day they're for.
let previousDayPrices = { gold: 0, silver: 0, platinum: 0, palladium: 0, date: null };

// ============================================
// MARKET HOURS DETECTION
// ============================================

/**
 * Check if precious metals markets are currently closed.
 * Markets open: Sunday 6pm ET through Friday 5pm ET.
 * Markets closed: Friday 5pm ET through Sunday 6pm ET, and on a market
 * holiday from 5pm ET the day before it until 6pm ET on the day itself.
 */
function areMarketsClosed(at = new Date()) {
  const now = etParts(at.getTime());
  const today = Date.UTC(now.year, now.month - 1, now.day);
  const dayOfWeek = new Date(today).getUTCDay();
  const hour = now.hour;

  return (
    dayOfWeek === 6 ||
    (dayOfWeek === 0 && hour < 18) ||
    (dayOfWeek === 5 && hour >= 17) ||
    (isMarketHoliday(today) && hour < 18) ||
    (hour >= 17 && isMarketHoliday(today + DAY_MS))
  );
}

// ============================================
// MARKET HOLIDAYS
// ============================================

// COMEX and NYMEX metals don't trade at all on New Year's Day, Good Friday
// and Christmas. A Christmas on Saturday closes the Friday before it and one
// on Sunday the Monday after. A New Year's Day on Sunday closes the Monday
// after, and one on Saturday closes nothing. Other US holidays only halt
// early, so they count as trading days. Each day is a UTC midnight standing
// for a calendar day in New York.
const DAY_MS = 86400 * 1000;

// Easter Sunday in the Gregorian calendar, by the anonymous algorithm.
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month - 1, day);
}

// The day a fixed-date holiday is kept on, or null when it falls on a
// Saturday and nothing closes for it.
function observed(dayMs, saturdayMovesToFriday) {
  const dow = new Date(dayMs).getUTCDay();
  if (dow === 0) return dayMs + DAY_MS;
  if (dow === 6) return saturdayMovesToFriday ? dayMs - DAY_MS : null;
  return dayMs;
}

function isMarketHoliday(dayMs) {
  const year = new Date(dayMs).getUTCFullYear();
  return (
    dayMs === observed(Date.UTC(year, 0, 1), false) ||
    dayMs === easterSunday(year) - 2 * DAY_MS ||
    dayMs === observed(Date.UTC(year, 11, 25), true)
  );
}

// A weekday the markets trade.
function isTradingDay(dayMs) {
  const dow = new Date(dayMs).getUTCDay();
  return dow !== 0 && dow !== 6 && !isMarketHoliday(dayMs);
}

// ============================================
// THE SESSION A DAY'S CHANGE MEASURES FROM
// ============================================

// Metals futures trade from 6 PM ET to 5 PM ET the next day, Sunday evening
// through Friday. A day's change measures from the last reading of the
// session before the current one, so a move after the 5 PM settle counts
// toward the next day, the way quote screens show it. It used to measure from
// the last reading of the prior UTC day, which ran an hour or two into the
// next session.
const SESSION_START_HOUR_ET = 18;

const etDateFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric',
  hourCycle: 'h23',
});

function etParts(ms) {
  const parts = {};
  for (const p of etDateFmt.formatToParts(new Date(ms))) parts[p.type] = p.value;
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  };
}

// The UTC time of a wall-clock time in New York. `day` can run past the end
// of the month, and Date.UTC carries it over.
function etWallToUtc(year, month, day, hour) {
  const wall = Date.UTC(year, month - 1, day, hour);
  let guess = wall + 5 * 3600 * 1000;
  for (let i = 0; i < 2; i += 1) {
    const p = etParts(guess);
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess += wall - seen;
  }
  return guess;
}

/**
 * The session the current day's change measures from, as the UTC times it
 * started and ended, plus its trade date in New York. After 6 PM ET a new
 * session has begun, so the one that just closed is the reference. From
 * Friday's close through Sunday's open the reference stays the one before
 * Friday's, so the weekend keeps showing Friday's move. A market holiday is
 * skipped the same way.
 */
function getReferenceSession(nowMs = Date.now()) {
  const now = etParts(nowMs);
  // The trade date of the session in progress, or of Friday's over a weekend.
  // Each date is a UTC midnight standing for a calendar day in New York.
  // A market holiday counts like a weekend day, so its closure keeps showing
  // the move of the last session that traded.
  let trade = Date.UTC(now.year, now.month - 1, now.day);
  if (now.hour >= SESSION_START_HOUR_ET) trade += DAY_MS;
  while (!isTradingDay(trade)) trade -= DAY_MS;

  // The trading day before it, skipping weekends and market holidays.
  let ref = trade - DAY_MS;
  while (!isTradingDay(ref)) ref -= DAY_MS;

  const d = new Date(ref);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  // Every session opens the evening before its trade date, Monday's on Sunday.
  return {
    date: d.toISOString().split('T')[0],
    start: new Date(etWallToUtc(y, m, day - 1, SESSION_START_HOUR_ET)).toISOString(),
    end: new Date(etWallToUtc(y, m, day, SESSION_START_HOUR_ET)).toISOString(),
  };
}

/**
 * The reference session's last prices, for the change calculation. Read from
 * price_log once per session, then kept in memory. `isCurrent` is false once
 * the fetch asking has been replaced by a newer one, and then what it read
 * isn't kept.
 */
async function getYesterdayPrices(isCurrent = () => true) {
  const session = getReferenceSession();

  if (previousDayPrices.date === session.end && previousDayPrices.gold > 0) {
    return previousDayPrices;
  }

  // The last row price_log holds for that session. Only live readings the
  // spike guard passed are logged, so built-in, cached and rejected prices
  // never become the reference. Readings in the hour after the 5 PM settle
  // hold the closing price, since nothing trades then.
  try {
    const { data, error } = await supabase
      .from('price_log')
      .select('gold_price, silver_price, platinum_price, palladium_price')
      .gte('timestamp', session.start)
      .lt('timestamp', session.end)
      .order('timestamp', { ascending: false })
      .limit(1)
      .single();

    if (!error && data && data.gold_price > 0) {
      const result = {
        gold: parseFloat(data.gold_price),
        silver: parseFloat(data.silver_price),
        platinum: data.platinum_price ? parseFloat(data.platinum_price) : 0,
        palladium: data.palladium_price ? parseFloat(data.palladium_price) : 0,
        date: session.end,
      };
      if (isCurrent()) previousDayPrices = result;
      return result;
    }
  } catch (err) {
    console.log('   Could not fetch the reference session prices:', err.message);
  }

  return null;
}

// ============================================
// CHANGE CALCULATION
// ============================================

/**
 * Calculate change data for all 4 metals given current prices and yesterday's prices.
 */
function calculateChanges(current, yesterday) {
  // A metal is measured only when both prices are real positive numbers.
  // Anything else leaves it empty, so a missing price never goes out as NaN.
  const calc = (cur, prev) => {
    if (!(Number.isFinite(cur) && cur > 0 && Number.isFinite(prev) && prev > 0)) return {};
    const amount = Math.round((cur - prev) * 100) / 100;
    const percent = Math.round(((cur - prev) / prev) * 10000) / 100;
    return { amount, percent, prevClose: prev };
  };

  const changes = {
    gold: calc(current?.gold, yesterday?.gold),
    silver: calc(current?.silver, yesterday?.silver),
    platinum: calc(current?.platinum, yesterday?.platinum),
    palladium: calc(current?.palladium, yesterday?.palladium),
  };
  // calculated only when at least one metal was measured.
  const measured = Object.values(changes).some((c) => 'percent' in c);
  return { ...changes, source: measured ? 'calculated' : 'unavailable' };
}

// ============================================
// FRIDAY CLOSE
// ============================================

// Friday close writes to app_state go out one at a time, in the order the
// closes were made. A write that stalls holds back the next one until it
// settles, so it can't land after a newer close, and a close that's been
// replaced by the time its write's turn comes isn't written at all.
let fridayCloseWrites = Promise.resolve();

// Whether the startup read of the stored close has come back, found or not.
let storedCloseLoaded = false;

// Built-in prices were never read from a live source, so they're never saved
// as the Friday close or loaded as one.
function isBuiltInClose(close) {
  return close.source === 'static-fallback';
}

/**
 * Save current prices as Friday close for weekend use.
 * Persists to Supabase so it survives Railway redeploys. The close is kept in
 * memory at once and its write waits its turn, so callers don't wait on it.
 * `isCurrent` is false once the fetch saving it has been replaced, and then
 * nothing is saved. Nothing is saved from built-in prices either.
 */
function saveFridayClose(data, isCurrent = () => true) {
  if (!isCurrent()) return;
  if (isBuiltInClose(data)) {
    console.log('   Prices are built-in, so the Friday close is left as it was');
    return;
  }
  const close = { ...data, savedAt: new Date().toISOString() };
  fridayCloseData = close;
  fridayCloseWrites = fridayCloseWrites.then(async () => {
    if (fridayCloseData !== close) return;
    try {
      await supabase
        .from('app_state')
        .upsert({ key: 'friday_close', value: close }, { onConflict: 'key' });
      console.log('   Saved Friday close prices to Supabase');
    } catch (err) {
      console.log('   Could not persist Friday close:', err.message);
    }
  });
}

/**
 * Load Friday close data from Supabase (called on startup).
 * A fetch can save a close while this read is out, and the stored close only
 * replaces that one when it's newer. A stored close on built-in prices isn't
 * used.
 */
async function loadFridayClose() {
  try {
    const { data, error } = await supabase
      .from('app_state')
      .select('value')
      .eq('key', 'friday_close')
      .single();
    if (!error && data && data.value) {
      if (isBuiltInClose(data.value)) {
        console.log("   The stored Friday close is on built-in prices, so it isn't used");
        return;
      }
      if (fridayCloseData && !isNewerFridayClose(data.value, fridayCloseData)) {
        console.log("   Kept the Friday close saved since startup, the stored one isn't newer");
        return;
      }
      fridayCloseData = data.value;
      console.log('   Loaded Friday close from Supabase');
    }
  } catch (err) {
    console.log('   No Friday close data in Supabase:', err.message);
  } finally {
    storedCloseLoaded = true;
  }
}

function getFridayClose() {
  return fridayCloseData;
}

// The kept close, when it belongs to the closure under way. A close read
// before the last trading day ended its session (one from the closure
// before, when the save ahead of a holiday never ran) is a week old, so it's
// passed over and the caller reads the prices fresh.
function getCurrentClose(at = Date.now()) {
  const close = fridayCloseData;
  if (!close) return null;
  const readAt = Date.parse(fridayQuotedAt(close) || close.savedAt || close.timestamp || '');
  if (!(readAt >= Date.parse(getReferenceSession(at).end))) return null;
  return close;
}

// When a saved Friday close's prices were read live. A close saved before
// quotedAt was kept has only the time it was saved. That's the same time
// when its source was live, and unknown when it was a fallback.
function fridayQuotedAt(friday) {
  if (friday.quotedAt !== undefined) return friday.quotedAt;
  return /fallback/.test(String(friday.source || '')) ? null : friday.timestamp || null;
}

// Whether close `a` is newer than close `b`. The one whose prices were read
// live later wins, and a close with no known live read counts as oldest. On a
// tie, the one saved later wins.
function isNewerFridayClose(a, b) {
  const time = (iso) => Date.parse(iso || '') || 0;
  const quotedA = time(fridayQuotedAt(a));
  const quotedB = time(fridayQuotedAt(b));
  if (quotedA !== quotedB) return quotedA > quotedB;
  return time(a.savedAt || a.timestamp) > time(b.savedAt || b.timestamp);
}

// ============================================
// LAST KNOWN Pt/Pd FROM PRICE_LOG
// ============================================

let lastKnownPtPd = { platinum: 2150, palladium: 1750 };

async function getLastKnownPtPd() {
  try {
    const { data, error } = await supabase
      .from('price_log')
      .select('platinum_price, palladium_price')
      .gt('platinum_price', 0)
      .order('timestamp', { ascending: false })
      .limit(1)
      .single();

    if (!error && data) {
      if (data.platinum_price > 0) lastKnownPtPd.platinum = parseFloat(data.platinum_price);
      if (data.palladium_price > 0) lastKnownPtPd.palladium = parseFloat(data.palladium_price);
    }
  } catch (err) {
    console.log('   Could not fetch last Pt/Pd from price_log:', err.message);
  }
  return lastKnownPtPd;
}

// ============================================
// PRICE FETCHING: PRIORITY CHAIN
// Yahoo Finance (free, unlimited) → MetalPriceAPI (fallback) → cache → static
// ============================================

/**
 * Priority 1: Yahoo Finance futures (free, no API key), all four metals.
 * GC=F, SI=F, PL=F and PA=F are the front-month gold, silver, platinum and
 * palladium contracts. Gold and silver must come back or this source fails.
 * Platinum and palladium fall back to MetalPriceAPI, then to the last live
 * value. They used to come only from MetalPriceAPI, polled every minute,
 * and when that stopped answering they froze at a months-old price.
 */
async function fetchFromYahooFinance(isCurrent = () => true) {
  console.log('   Attempting Yahoo Finance (primary)...');
  const headers = { 'User-Agent': 'Mozilla/5.0 (compatible; TroyStack/1.0)' };
  const quote = (symbol) => axios
    .get(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}`, { headers, timeout: 8000 })
    .then((res) => res?.data?.chart?.result?.[0]?.meta?.regularMarketPrice || null)
    .catch(() => null);
  const round2 = (n) => Math.round(n * 100) / 100;

  const [goldPrice, silverPrice, platinumPrice, palladiumPrice] = await Promise.all([
    quote('GC=F'), quote('SI=F'), quote('PL=F'), quote('PA=F'),
  ]);

  if (!goldPrice || !silverPrice) throw new Error('Yahoo Finance returned no gold/silver prices');

  let platinum = platinumPrice ? round2(platinumPrice) : null;
  let palladium = palladiumPrice ? round2(palladiumPrice) : null;

  if (!platinum || !palladium) {
    try {
      const ptpdResult = await fetchPtPdFromMetalPriceAPI();
      platinum = platinum || ptpdResult.platinum;
      palladium = palladium || ptpdResult.palladium;
    } catch { /* fall back to the last live value */ }
  }

  // Remember live values, so a later miss falls back to today's price
  // rather than whatever price_log held when the server started. A fetch
  // that's been replaced by a newer one leaves them alone.
  if (isCurrent()) {
    if (platinum) lastKnownPtPd.platinum = platinum;
    if (palladium) lastKnownPtPd.palladium = palladium;
  }

  return {
    gold: round2(goldPrice),
    silver: round2(silverPrice),
    platinum: platinum || lastKnownPtPd.platinum,
    palladium: palladium || lastKnownPtPd.palladium,
    source: 'yahoo_finance',
    // A metal that fell back to the last known value wasn't read live this time.
    live: { gold: true, silver: true, platinum: Boolean(platinum), palladium: Boolean(palladium) },
  };
}

/**
 * Fetch Pt/Pd from MetalPriceAPI (used as supplement to Yahoo Finance).
 */
async function fetchPtPdFromMetalPriceAPI() {
  const apiKey = process.env.METAL_PRICE_API_KEY;
  if (!apiKey) throw new Error('No METAL_PRICE_API_KEY');

  const { data } = await axios.get(
    `https://api.metalpriceapi.com/v1/latest?api_key=${apiKey}&base=USD&currencies=XPT,XPD`,
    { timeout: 8000 }
  );

  return {
    platinum: data.rates?.XPT ? Math.round((1 / data.rates.XPT) * 100) / 100 : null,
    palladium: data.rates?.XPD ? Math.round((1 / data.rates.XPD) * 100) / 100 : null,
  };
}

/**
 * Priority 2: MetalPriceAPI (all 4 metals — fallback when Yahoo is down)
 */
async function fetchFromMetalPriceAPI() {
  const apiKey = process.env.METAL_PRICE_API_KEY;
  if (!apiKey) throw new Error('No METAL_PRICE_API_KEY configured');

  console.log('   Attempting MetalPriceAPI (fallback)...');
  const response = await axios.get(
    `https://api.metalpriceapi.com/v1/latest?api_key=${apiKey}&base=USD&currencies=XAU,XAG,XPT,XPD`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TroyStack/1.0)', Accept: 'application/json' }, timeout: 10000 }
  );

  const data = response.data;
  let gold, silver, platinum, palladium;

  if (data.rates) {
    gold = data.rates.XAU ? Math.round((1 / data.rates.XAU) * 100) / 100 : null;
    silver = data.rates.XAG ? Math.round((1 / data.rates.XAG) * 100) / 100 : null;
    platinum = data.rates.XPT ? Math.round((1 / data.rates.XPT) * 100) / 100 : null;
    palladium = data.rates.XPD ? Math.round((1 / data.rates.XPD) * 100) / 100 : null;
  }

  if (!gold || !silver) throw new Error('MetalPriceAPI returned no gold/silver prices');

  return {
    gold, silver,
    platinum: platinum || lastKnownPtPd.platinum,
    palladium: palladium || lastKnownPtPd.palladium,
    source: 'metalpriceapi',
    live: { gold: true, silver: true, platinum: Boolean(platinum), palladium: Boolean(palladium) },
  };
}

/**
 * The prices the spike guard measures a new reading against. The cache's
 * prices when they were read live (a cached fallback still holds the last live
 * reading). Built-in prices were never read live, so then the last trading
 * day's prices, or null when there are none.
 */
function spikeReference(cache, yesterday) {
  if (cache.source !== 'static-fallback') return { gold: cache.prices.gold, silver: cache.prices.silver };
  if (yesterday && yesterday.gold > 0) return { gold: yesterday.gold, silver: yesterday.silver };
  return null;
}

// ============================================
// MAIN FETCH FUNCTION
// ============================================

/**
 * Fetch live spot prices with priority fallback chain.
 * Updates the in-memory cache, logs to price_log, handles Friday close.
 * Callers use fetchLiveSpotPrices below, which shares a fetch in progress.
 * `generation` is the number fetchLiveSpotPrices gave this fetch. A fetch
 * that's been replaced still runs to the end, so it checks before it writes
 * and writes nothing once a newer fetch has started.
 */
async function fetchLiveSpotPricesNow(generation) {
  const isCurrent = () => generation === liveFetchGeneration;
  try {
    console.log('\n💰 [Price Fetcher] Fetching live spot prices...');

    let fetched = null;

    // Priority 1: Yahoo Finance (free, unlimited)
    try {
      fetched = await fetchFromYahooFinance(isCurrent);
      console.log(`   Yahoo Finance: Gold $${fetched.gold}, Silver $${fetched.silver}, Pt $${fetched.platinum}, Pd $${fetched.palladium}`);
    } catch (err) {
      console.log(`   Yahoo Finance failed: ${err.message}`);
    }

    // Priority 2: MetalPriceAPI (fallback)
    if (!fetched) {
      try {
        fetched = await fetchFromMetalPriceAPI();
        console.log(`   MetalPriceAPI: Gold $${fetched.gold}, Silver $${fetched.silver}, Pt $${fetched.platinum}, Pd $${fetched.palladium}`);
      } catch (err) {
        console.log(`   MetalPriceAPI failed: ${err.message}`);
      }
    }

    // Priority 3: Use last cached prices. Built-in prices stay labeled as
    // built-in, so they're never taken for a real reading after a second failure.
    if (!fetched && spotPriceCache.lastUpdated) {
      console.log('   Using last cached prices (all APIs failed)');
      fetched = {
        ...spotPriceCache.prices,
        source: spotPriceCache.source === 'static-fallback' ? 'static-fallback' : 'cached-fallback',
        live: NONE_LIVE,
      };
    }

    // Priority 4: Static fallback
    if (!fetched) {
      console.log('   All APIs failed, no cache — using static fallback');
      fetched = {
        gold: 5150, silver: 87, platinum: 2170, palladium: 1780,
        source: 'static-fallback',
        live: NONE_LIVE,
      };
    }

    // When the prices were read. The database reads below can be slow, and a
    // reading taken at 4:59 PM on a Friday is still a trading-hours reading
    // when they finish after 5. So price_log, the Friday close and the
    // closed-market checks go by this time, not by when the fetch finished.
    const readAt = new Date();

    // Always self-calculate change from last trading day's price_log entry
    const yesterday = await getYesterdayPrices(isCurrent);

    // A newer fetch started while this one waited, and its prices are newer.
    // This one leaves the cache, the Friday close and price_log to it.
    if (!isCurrent()) {
      console.log('   Replaced by a newer fetch, so these prices are dropped');
      return spotPriceCache;
    }

    const changeData = calculateChanges(fetched, yesterday);

    const marketsClosed = areMarketsClosed(readAt);

    // The spike guard measures this reading against the last one read live.
    // Built-in prices were never read live, so on a fresh start it measures
    // against the last trading day's price instead, or skips the check when
    // there's none. Taken before the cache update.
    const prevPrices = spikeReference(spotPriceCache, yesterday);

    // Update cache. Live prices are quoted at the time they were read, a
    // fallback to the cached prices keeps the time those were read live, and
    // built-in prices were never read live at all.
    const now = new Date();
    let quotedAt = readAt.toISOString();
    if (fetched.source === 'cached-fallback') quotedAt = spotPriceCache.quotedAt;
    else if (fetched.source === 'static-fallback') quotedAt = null;
    spotPriceCache = {
      prices: { gold: fetched.gold, silver: fetched.silver, platinum: fetched.platinum, palladium: fetched.palladium },
      lastUpdated: now,
      quotedAt,
      source: fetched.source,
      change: changeData,
      live: fetched.live,
      marketsClosed,
    };

    console.log(`   Prices updated: Gold $${fetched.gold}, Silver $${fetched.silver} [${fetched.source}]${marketsClosed ? ' [MARKETS CLOSED]' : ''}`);

    // Save as Friday close if it's Friday afternoon (after 4pm ET), or the
    // afternoon before a market holiday, whose close is served the same way
    // until the markets open again. Not once markets close at 5, though. A
    // fetch then (a deploy on Friday evening runs one) read nothing that
    // traded, and the close it replaced was.
    const readParts = etParts(readAt.getTime());
    const readDay = Date.UTC(readParts.year, readParts.month - 1, readParts.day);
    const closesAfterToday = new Date(readDay).getUTCDay() === 5 || isMarketHoliday(readDay + DAY_MS);
    if (!marketsClosed && closesAfterToday && readParts.hour >= 16) {
      console.log('   Last afternoon before a closure — saving as Friday close');
      saveFridayClose({
        prices: spotPriceCache.prices,
        timestamp: spotPriceCache.lastUpdated.toISOString(),
        quotedAt: spotPriceCache.quotedAt,
        source: spotPriceCache.source,
        change: spotPriceCache.change,
        live: spotPriceCache.live,
      }, isCurrent);
    }

    // Log to price_log (non-blocking) — skip fallback data to avoid polluting the log
    if (fetched.source === 'static-fallback' || fetched.source === 'cached-fallback') {
      console.log(`   Skipping price_log — source is ${fetched.source}`);
    } else {
      // Spike guard: reject if gold or silver moved more than 10% from the reference above
      const goldPctChange = prevPrices && prevPrices.gold > 0 ? Math.abs((fetched.gold - prevPrices.gold) / prevPrices.gold) : 0;
      const silverPctChange = prevPrices && prevPrices.silver > 0 ? Math.abs((fetched.silver - prevPrices.silver) / prevPrices.silver) : 0;

      // The reading is still served, so Troy is told it isn't confirmed and
      // never takes it for a new record (services/troy-history.js).
      spotPriceCache.spikeRejected = goldPctChange > 0.10 || silverPctChange > 0.10;
      if (spotPriceCache.spikeRejected) {
        console.log(`   ⚠️ Spike guard: Gold ${(goldPctChange * 100).toFixed(1)}%, Silver ${(silverPctChange * 100).toFixed(1)}% — skipping price_log`);
      } else if (marketsClosed) {
        // The cron only fetches while markets are open, so this is a startup
        // fetch over the weekend. Its row would read as the newest price, ahead
        // of Friday's close, in the widget and in Monday's reference.
        console.log('   Markets closed, so price_log is skipped');
      } else {
        logPriceToSupabase(spotPriceCache.prices, fetched.source, readAt).catch(err => {
          console.log('   Price log skipped:', err.message);
        });
      }
    }

    return spotPriceCache;

  } catch (error) {
    console.error('   Failed to fetch spot prices:', error.message);

    if (spotPriceCache.lastUpdated || !isCurrent()) {
      console.log('   Using last cached prices (fetch error)');
      return spotPriceCache;
    }

    spotPriceCache.prices = { gold: 5150, silver: 87, platinum: 2170, palladium: 1780 };
    spotPriceCache.lastUpdated = new Date();
    spotPriceCache.source = 'static-fallback';
    spotPriceCache.live = NONE_LIVE;
    return spotPriceCache;
  }
}

// ============================================
// PRICE_LOG WRITER
// ============================================

/**
 * Write current prices to price_log table in Supabase, stamped with the time
 * they were read.
 */
async function logPriceToSupabase(prices, source, readAt = new Date()) {
  if (!prices || !prices.gold || !prices.silver) return;

  const { error } = await supabase
    .from('price_log')
    .insert({
      timestamp: readAt.toISOString(),
      gold_price: prices.gold,
      silver_price: prices.silver,
      platinum_price: prices.platinum || null,
      palladium_price: prices.palladium || null,
      source: source || 'unknown',
    });

  if (error) {
    console.log('   price_log insert error:', error.message);
  } else {
    console.log(`   price_log: Gold $${prices.gold}, Silver $${prices.silver} [${source}]`);
  }
}

// ============================================
// PUBLIC API: GET CACHED OR FRESH PRICES
// ============================================

// One live fetch at a time. Anyone who asks while one runs, the minute cron,
// startup, or a burst of questions right after a deploy, shares it instead of
// running the whole Yahoo and MetalPriceAPI chain again. A fetch still running
// 30 seconds after it started is taken as hung. Everyone waiting on it gets
// the cached prices then, however late they joined, and the next caller starts
// a fresh one. The hung one can still finish later, so each fetch gets a
// number and only the newest one writes. A late finish can't put back older
// prices.
const LIVE_FETCH_STALL_MS = 30 * 1000;
let liveFetch = null;
let liveFetchStartedAt = 0;
let liveFetchGeneration = 0;
function fetchLiveSpotPrices() {
  if (liveFetch && Date.now() - liveFetchStartedAt >= LIVE_FETCH_STALL_MS) {
    console.log('   [Price Fetcher] Live fetch still running after 30s, starting another');
    liveFetch = null;
  }
  if (!liveFetch) {
    liveFetchStartedAt = Date.now();
    liveFetchGeneration += 1;
    const fetching = fetchLiveSpotPricesNow(liveFetchGeneration);
    // The deadline runs from the fetch's start, not from when a caller joined.
    // The timer's cleared if the fetch settles first, and unref keeps it from
    // holding the process open.
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        console.log('   [Price Fetcher] Live fetch still running after 30s, its callers get the cached prices');
        resolve(spotPriceCache);
      }, LIVE_FETCH_STALL_MS);
      timer.unref?.();
    });
    const current = Promise.race([fetching, deadline]).finally(() => {
      clearTimeout(timer);
      if (liveFetch === current) liveFetch = null;
    });
    liveFetch = current;
  }
  return liveFetch;
}

/**
 * Get prices — returns cached if fresh (<10min), otherwise fetches.
 * This is the main function called by the /v1/prices route.
 */
async function getSpotPrices() {
  const marketsClosed = areMarketsClosed();

  // If markets closed, return Friday close data if available
  if (marketsClosed) {
    let friday = getCurrentClose();

    // If there's no close for this closure but we have cached data, save it
    // as the close. Not before the startup read of the stored close is back,
    // though. A close from the last trading day may be on its way, and the
    // cache, read later, would win over it. Once the stored close is in and
    // is older than the last trading day, the cache replaces it. Its change
    // measures from the session before the last trading day, so it carries
    // that day's move.
    if (!friday && spotPriceCache.lastUpdated && storedCloseLoaded) {
      saveFridayClose({
        prices: spotPriceCache.prices,
        timestamp: spotPriceCache.lastUpdated.toISOString(),
        quotedAt: spotPriceCache.quotedAt,
        source: spotPriceCache.source,
        change: spotPriceCache.change,
        live: spotPriceCache.live,
      });
      friday = getCurrentClose();
    }

    // A close's timestamp is when its fetch finished, which can be just past
    // 5 PM for a reading taken before it. Over the weekend getSpotPrices
    // callers (/v1/prices, MCP, junk silver, Troy's stack moves) get when the
    // prices were read instead, and the finish time when that's unknown.
    // getPriceSnapshot keeps the rebuild time, and its quotedAt has the read.
    if (friday) {
      return {
        prices: friday.prices,
        timestamp: fridayQuotedAt(friday) || friday.timestamp,
        quotedAt: fridayQuotedAt(friday),
        source: friday.source + ' (friday-close)',
        cacheAgeMinutes: 0,
        change: friday.change || { gold: {}, silver: {}, platinum: {}, palladium: {}, source: 'unavailable' },
        live: friday.live,
        marketsClosed: true,
      };
    }
    // No Friday close — fall through to fetch
  }

  // Check cache TTL
  const cacheAge = spotPriceCache.lastUpdated
    ? Date.now() - spotPriceCache.lastUpdated.getTime()
    : Infinity;

  if (cacheAge < CACHE_TTL_MS) {
    return {
      prices: spotPriceCache.prices,
      timestamp: spotPriceCache.lastUpdated.toISOString(),
      quotedAt: spotPriceCache.quotedAt,
      source: spotPriceCache.source,
      cacheAgeMinutes: Math.round((cacheAge / 60000) * 10) / 10,
      change: spotPriceCache.change,
      live: spotPriceCache.live,
      spikeRejected: Boolean(spotPriceCache.spikeRejected),
      marketsClosed,
    };
  }

  // Cache stale — fetch fresh
  await fetchLiveSpotPrices();

  return {
    prices: spotPriceCache.prices,
    timestamp: spotPriceCache.lastUpdated ? spotPriceCache.lastUpdated.toISOString() : new Date().toISOString(),
    quotedAt: spotPriceCache.quotedAt,
    source: spotPriceCache.source,
    cacheAgeMinutes: 0,
    change: spotPriceCache.change,
    live: spotPriceCache.live,
    spikeRejected: Boolean(spotPriceCache.spikeRejected),
    marketsClosed: spotPriceCache.marketsClosed,
  };
}

/**
 * Get raw cached prices (for other modules like alerts).
 */
function getCachedPrices() {
  return spotPriceCache.prices;
}

/**
 * One reading of the prices: the prices, the change measured against them and
 * where they came from, so a prompt built from it agrees with itself. While
 * markets are closed it's the Friday close, the same reading getSpotPrices
 * gives the app. A weekend fetch measures its change against Friday's own
 * last price, so the live cache would read the last session as flat.
 * timestamp is when the reading was last rebuilt, and quotedAt is when its
 * prices were last read from a live source, which a failed fetch doesn't move.
 * live says which metals' prices that fetch read live. A Friday close saved
 * before it was kept has none, and every metal counts as live then.
 */
function getPriceSnapshot() {
  const friday = areMarketsClosed() ? getCurrentClose() : null;
  if (friday && friday.prices) {
    return {
      prices: { ...friday.prices },
      change: friday.change || { gold: {}, silver: {}, platinum: {}, palladium: {}, source: 'unavailable' },
      source: `${friday.source} (friday-close)`,
      marketsClosed: true,
      timestamp: friday.timestamp || null,
      quotedAt: fridayQuotedAt(friday),
      live: friday.live,
    };
  }
  return {
    prices: { ...spotPriceCache.prices },
    change: spotPriceCache.change,
    source: spotPriceCache.source,
    marketsClosed: areMarketsClosed(),
    timestamp: spotPriceCache.lastUpdated ? spotPriceCache.lastUpdated.toISOString() : null,
    quotedAt: spotPriceCache.quotedAt,
    live: spotPriceCache.live,
    spikeRejected: Boolean(spotPriceCache.spikeRejected),
  };
}

/**
 * Initialize the price fetcher: load Friday close, fetch initial prices.
 */
async function initPriceFetcher() {
  await loadFridayClose();
  await getLastKnownPtPd();
  await fetchLiveSpotPrices();
  console.log('💰 [Price Fetcher] Initialized');
}

module.exports = {
  getSpotPrices,
  getPriceSnapshot,
  getCachedPrices,
  fetchLiveSpotPrices,
  initPriceFetcher,
  areMarketsClosed,
  isMarketHoliday,
  logPriceToSupabase,
  fetchFromYahooFinance,
  getReferenceSession,
  getYesterdayPrices,
  calculateChanges,
};
