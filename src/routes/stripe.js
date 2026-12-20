const crypto = require('node:crypto');
const express = require('express');
const supabase = require('../lib/supabase');
const { safeRedirect, cleanCampaign, signedInUserId, liveSubscriptions, subscriptionTier, paidLifetimeSessions, soldLifetime } = require('../lib/stripe-checks');
const { bumpFunnel } = require('./funnel');
const { appStorePlanOnRecord, hadAppStorePlan, revenueCatHoldings, syncStorePlan, withAccountTurn } = require('./revenuecat-webhook');

const router = express.Router();

// Initialize Stripe (conditionally)
const stripe = process.env.STRIPE_SECRET_KEY
  ? require('stripe')(process.env.STRIPE_SECRET_KEY)
  : null;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const STRIPE_GOLD_MONTHLY_PRICE_ID = process.env.STRIPE_GOLD_MONTHLY_PRICE_ID;
const STRIPE_GOLD_YEARLY_PRICE_ID = process.env.STRIPE_GOLD_YEARLY_PRICE_ID;
const STRIPE_GOLD_LIFETIME_PRICE_ID = process.env.STRIPE_GOLD_LIFETIME_PRICE_ID;

if (!stripe) {
  console.warn('⚠️ Stripe disabled: missing STRIPE_SECRET_KEY');
}

// ============================================
// HELPERS
// ============================================

function isUUID(str) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);
}

function mapStripePriceToTier(priceId) {
  if (!priceId) return 'free';
  if (priceId === STRIPE_GOLD_LIFETIME_PRICE_ID) return 'lifetime';
  if (priceId === STRIPE_GOLD_MONTHLY_PRICE_ID) return 'gold';
  if (priceId === STRIPE_GOLD_YEARLY_PRICE_ID) return 'gold';
  return 'free';
}

function isLifetimePrice(priceId) {
  return priceId === STRIPE_GOLD_LIFETIME_PRICE_ID;
}

// The products the Gold prices belong to, read from Stripe and kept for six
// hours. A subscriber on an older Gold price still counts, and a subscription
// to anything else in the account never does. A failed read throws rather
// than caching half the list, so nobody gets a confident answer from it.
const GOLD_PRODUCT_TTL_MS = 6 * 60 * 60 * 1000;
let goldProductCache = { at: 0, ids: new Set() };
async function goldProductIds() {
  if (goldProductCache.ids.size > 0 && Date.now() - goldProductCache.at < GOLD_PRODUCT_TTL_MS) return goldProductCache.ids;
  const configured = [STRIPE_GOLD_MONTHLY_PRICE_ID, STRIPE_GOLD_YEARLY_PRICE_ID, STRIPE_GOLD_LIFETIME_PRICE_ID].filter(Boolean);
  if (configured.length === 0) throw new Error('No Gold prices are configured');
  const ids = new Set();
  for (const priceId of configured) {
    const price = await stripe.prices.retrieve(priceId);
    const product = typeof price.product === 'string' ? price.product : price.product?.id;
    if (product) ids.add(product);
  }
  goldProductCache = { at: Date.now(), ids };
  return ids;
}

function resetGoldProductCache() {
  goldProductCache = { at: 0, ids: new Set() };
}
// For tests. Set on the router, which is what this module exports.
router.resetGoldProductCache = resetGoldProductCache;

// The plan a subscription's price gives: a configured Gold price, or another
// price on the Gold product. Anything else gives free. Throws when the Gold
// product can't be read, since that isn't an answer.
async function tierForSubscriptionPrice(price) {
  const mapped = price?.id ? mapStripePriceToTier(price.id) : 'free';
  if (mapped !== 'free') return mapped;
  return subscriptionTier(price, mapStripePriceToTier, await goldProductIds()) || 'free';
}

// The tier for a completed checkout's subscription. When the Gold product
// can't be read, the tier this API wrote on the session when it opened the
// checkout stands, since it only opens checkouts for Gold prices. A session
// without one is retried rather than recorded as free.
async function tierForCheckout(session, price) {
  try {
    return await tierForSubscriptionPrice(price);
  } catch (e) {
    const recorded = session.metadata?.tier;
    if (recorded === 'gold' || recorded === 'lifetime') {
      console.warn(`⚠️ [Stripe] Gold product unreadable, keeping the session's ${recorded}:`, e.message);
      return recorded;
    }
    throw e;
  }
}

// The plan the funnel counts a Gold price under: lifetime, or the price's
// billing interval. Anything else counts as blank.
function funnelPlan(tier, price) {
  if (tier === 'lifetime') return 'lifetime';
  const interval = price?.recurring?.interval;
  return interval === 'year' ? 'yearly' : interval === 'month' ? 'monthly' : '';
}

// Stripe event ids already counted by this instance, newest last, so an event
// Stripe delivers twice isn't counted twice. Held in memory only, since the
// funnel keeps nothing that leads back to a customer.
const countedEvents = new Set();
function firstCount(eventId) {
  if (!eventId) return true;
  if (countedEvents.has(eventId)) return false;
  countedEvents.add(eventId);
  if (countedEvents.size > 1000) countedEvents.delete(countedEvents.values().next().value);
  return true;
}

// Counts a Gold free week that became a paid plan. Only a Gold price
// counts. A Gold product that can't be read leaves it uncounted rather than
// fail an event whose plan is already saved.
async function countTrialConverted(subscription) {
  const price = subscription?.items?.data?.[0]?.price;
  let tier;
  try {
    tier = await tierForSubscriptionPrice(price);
  } catch (e) {
    console.warn('[Funnel] Could not read the Gold product to count a trial that converted:', e.message);
    return;
  }
  if (tier === 'free') return;
  await bumpFunnel(supabase, { step: 'trial_convert', plan: funnelPlan(tier, price), campaign: subscription.metadata?.campaign });
}

// Every record a Stripe list holds, newest first, a page at a time. A history
// longer than this reads throws, since stopping partway isn't an answer.
async function* everyRecord(list, params, { pageSize = 100, maxPages = 10 } = {}) {
  let startingAfter;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await list({ ...params, limit: pageSize, ...(startingAfter ? { starting_after: startingAfter } : {}) });
    const data = res.data || [];
    for (const record of data) yield record;
    if (!res.has_more || data.length === 0) return;
    startingAfter = data[data.length - 1].id;
  }
  throw new Error(`More than ${pageSize * maxPages} Stripe records to check`);
}

// Every completed checkout for a customer. Abandoned checkouts aren't
// complete, so they never crowd out a purchase.
function completedCheckouts(customerId) {
  return everyRecord((p) => stripe.checkout.sessions.list(p), { customer: customerId, status: 'complete' });
}

// Every subscription a customer has had, whatever its status.
function customerSubscriptions(customerId) {
  return everyRecord((p) => stripe.subscriptions.list(p), { customer: customerId, status: 'all' });
}

// How much a Gold subscription's status gives, best first: paid up, active or
// in its free week, then past_due while Stripe retries a failed renewal, then
// unpaid, whose retries ran out. Wherever one subscription or customer is
// picked over others, the best status wins, so a failing or dead one never
// stands in for one that's paid up.
function statusRank(status) {
  if (status === 'active' || status === 'trialing') return 0;
  if (status === 'past_due') return 1;
  if (status === 'unpaid') return 2;
  return 3;
}

// A checkout this API opened records its tier. A one-time checkout without one
// counts as lifetime only when it sold the lifetime price or a one-time price
// on the Gold product, so a payment for anything else in the account never
// becomes a plan.
async function isLifetimeCheckout(session) {
  const recorded = session.metadata?.tier;
  if (recorded) return recorded === 'lifetime';
  const items = [];
  for await (const item of everyRecord((p) => stripe.checkout.sessions.listLineItems(session.id, p), {})) items.push(item);
  if (soldLifetime(items, STRIPE_GOLD_LIFETIME_PRICE_ID, null)) return true;
  if (!items.some((item) => item?.price?.type === 'one_time')) return false;
  return soldLifetime(items, STRIPE_GOLD_LIFETIME_PRICE_ID, await goldProductIds());
}

// A chargeback that's open or lost holds the money back. An inquiry, a
// dispute status starting warning_, isn't a chargeback yet, and a won dispute
// gives the money back.
const CHARGEBACK_HOLDS = ['needs_response', 'under_review', 'lost'];

// A lifetime payment counts until it's refunded in full or a chargeback is
// opened on it, and counts again if the seller wins. Stripe leaves a charge
// marked unrefunded when a dispute is lost, so a disputed charge has its
// disputes read.
async function lifetimeStillPaid(session) {
  const intentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  if (!intentId) return true;
  const intent = await stripe.paymentIntents.retrieve(intentId, { expand: ['latest_charge'] });
  const charge = intent.latest_charge;
  if (!charge || typeof charge !== 'object') return true;
  if (charge.refunded) return false;
  if (charge.disputed) {
    const disputes = await stripe.disputes.list({ payment_intent: intentId, limit: 100 });
    if ((disputes.data || []).some((d) => CHARGEBACK_HOLDS.includes(d.status))) return false;
  }
  return true;
}

// What Stripe says a customer paid for, or null. Lifetime comes first, since
// it outlasts any subscription the customer also has. It's a one-time payment
// with no subscription, so it counts when any paid lifetime checkout is still
// paid. Otherwise a live subscription to a Gold price or product gives Gold,
// a paid-up one before one past due, and a subscription to anything else
// gives nothing. Both histories are read to the end.
async function planFromStripe(customerId) {
  for await (const checkout of completedCheckouts(customerId)) {
    const [session] = paidLifetimeSessions([checkout]);
    if (!session || !(await isLifetimeCheckout(session))) continue;
    if (await lifetimeStillPaid(session)) return { tier: 'lifetime', status: 'active', trialEnd: null };
  }

  let products = null;
  let pastDue = null;
  for await (const sub of customerSubscriptions(customerId)) {
    const [live] = liveSubscriptions([sub]);
    if (!live || (pastDue && statusRank(live.status) >= statusRank(pastDue.status))) continue;
    const price = live.items?.data?.[0]?.price;
    if (!products && mapStripePriceToTier(price?.id) === 'free') products = await goldProductIds();
    const tier = subscriptionTier(price, mapStripePriceToTier, products);
    if (!tier) continue;
    const plan = { tier, status: live.status, trialEnd: live.trial_end ? new Date(live.trial_end * 1000).toISOString() : null };
    if (statusRank(live.status) === 0) return plan;
    pastDue = plan;
  }
  return pastDue;
}

// Every Stripe customer made for an account. Checkout used to make a new
// customer each time, so an account can have several while the profile keeps
// only the latest. They're found by the supabase_user_id this API puts in a
// customer's metadata. Stripe's search can lag a minute behind, so the
// profile's own customer is always included. With strict, a search that fails
// throws, since an answer from one customer of several isn't an answer.
async function customersFor(userId, profileCustomerId, { strict = false } = {}) {
  const ids = profileCustomerId ? [profileCustomerId] : [];
  try {
    let page;
    for (let n = 0; n < 3; n += 1) {
      const res = await stripe.customers.search({
        query: `metadata['supabase_user_id']:'${userId}'`,
        limit: 100,
        ...(page ? { page } : {}),
      });
      for (const c of res.data || []) if (c?.id && !ids.includes(c.id)) ids.push(c.id);
      if (!res.has_more || !res.next_page) break;
      page = res.next_page;
    }
  } catch (e) {
    if (strict) throw e;
    console.warn('⚠️ [Stripe] Customer search failed:', e.message);
  }
  return ids;
}

// Accounts whose profile has no customer and whose search found none, kept
// ten minutes, so asking about a free account again doesn't search Stripe
// every time.
const NO_CUSTOMER_TTL_MS = 10 * 60 * 1000;
const noCustomerSeen = new Map();
// For tests. Set on the router, which is what this module exports.
router.resetCustomerSearchCache = () => noCustomerSeen.clear();

// What Stripe holds for an account across all its customers. Lifetime on any
// of them wins, then a paid-up Gold subscription, then one past due. A
// profile with no customer can still have one, when an older checkout's id
// never reached the profile, so the account's customers are searched for it
// too.
async function planForUser(userId, profileCustomerId) {
  let customers;
  if (profileCustomerId) {
    customers = await customersFor(userId, profileCustomerId, { strict: true });
  } else {
    const seen = noCustomerSeen.get(userId);
    if (seen && Date.now() - seen < NO_CUSTOMER_TTL_MS) return null;
    customers = await customersFor(userId, null, { strict: true });
    if (customers.length === 0) {
      if (noCustomerSeen.size > 10000) noCustomerSeen.clear();
      noCustomerSeen.set(userId, Date.now());
      return null;
    }
  }
  let found = null;
  for (const customerId of customers) {
    const plan = await planFromStripe(customerId);
    if (plan?.tier === 'lifetime') return { ...plan, customerId };
    if (plan && (!found || statusRank(plan.status) < statusRank(found.status))) found = { ...plan, customerId };
  }
  return found;
}

// What a profile should read once a plan it had ends: the plan Stripe still
// holds for the account, or free. A failed Stripe read throws, so the caller
// tries again rather than saving free over a plan that's still paid.
async function planAfterEnding(userId, customerId) {
  return (await planForUser(userId, customerId)) || { tier: 'free', status: null, trialEnd: null };
}

// The RevenueCat webhook asks the same question when an App Store plan ends,
// since the account may hold a plan bought on the web.
if (stripe) require('./revenuecat-webhook').setWebPlanCheck(planAfterEnding);

// What an account holds when a web lifetime payment stops counting, or counts
// again: any plan Stripe still holds, lifetime first, then a plan the App
// Store still owes it from the RevenueCat record, or free. A Stripe or record
// read that fails throws.
async function planWithoutLostLifetime(userId, customerId) {
  const web = await planForUser(userId, customerId);
  if (web) return web;
  return (await appStorePlanOnRecord(userId)) || { tier: 'free', status: null, trialEnd: null };
}

// The profile fields for such a plan. An App Store subscription keeps its
// expiry, so a web subscription ending later can see it still runs, and one
// in its free trial is trialing until then, as the RevenueCat webhook writes it.
function profileFieldsFor(plan) {
  if (plan.source === 'app_store') {
    const expires = plan.expiresAt ? new Date(plan.expiresAt).toISOString() : null;
    return {
      subscription_tier: plan.tier,
      subscription_status: plan.trial ? 'trialing' : 'active',
      trial_end: plan.trial ? expires : null,
      ...(expires ? { subscription_expires_at: expires } : {}),
    };
  }
  return { subscription_tier: plan.tier, subscription_status: plan.status ?? null, trial_end: plan.trialEnd ?? null };
}

// The completed lifetime checkout a payment was for, or null when it was for
// anything else, such as a subscription invoice.
async function lifetimeCheckoutFor(paymentIntentId) {
  const res = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
  const session = res.data?.[0];
  if (!session || session.mode !== 'payment' || !(await isLifetimeCheckout(session))) return null;
  return session;
}

// The account behind a Stripe customer: the profile that holds the customer,
// or, for a customer an earlier checkout made and the profile no longer
// holds, the account named in the customer's metadata.
// A profile read that failed throws, so the webhook answers 500 and Stripe
// sends the event again. No matching row (PGRST116) is an answer, not a failure.
function profileRead({ data, error }) {
  if (error && error.code !== 'PGRST116') throw new Error(`Profile read failed: ${error.message}`);
  return data || null;
}

async function profileForCustomer(customerId) {
  const byCustomer = profileRead(await supabase
    .from('profiles')
    .select('id, subscription_tier, stripe_customer_id, subscription_expires_at')
    .eq('stripe_customer_id', customerId)
    .single());
  if (byCustomer) return byCustomer;
  const customer = await stripe.customers.retrieve(customerId);
  const userId = customer?.metadata?.supabase_user_id;
  if (!userId || !isUUID(userId)) return null;
  return profileRead(await supabase
    .from('profiles')
    .select('id, subscription_tier, stripe_customer_id, subscription_expires_at')
    .eq('id', userId)
    .single());
}

// An App Store plan RevenueCat says still runs. Only the RevenueCat webhook
// writes subscription_expires_at, so a future one means Apple is still
// billing, and a web subscription that ends doesn't end that.
function appStorePlanRunning(profile) {
  const until = Date.parse(profile?.subscription_expires_at || '');
  return Number.isFinite(until) && until > Date.now() && profile.subscription_tier === 'gold';
}

// Gold whose App Store expiry has passed: a plan whose period ended with no
// EXPIRATION from RevenueCat yet to settle it, late or lost.
function appStoreGoldPastExpiry(profile) {
  const until = Date.parse(profile?.subscription_expires_at || '');
  return Number.isFinite(until) && until <= Date.now() && profile.subscription_tier === 'gold';
}

// Lifetime outlasts anything a later checkout adds, so a profile that reads
// lifetime keeps it.
async function keepLifetime(userId, tier) {
  if (tier === 'lifetime') return tier;
  const data = profileRead(await supabase.from('profiles').select('subscription_tier').eq('id', userId).single());
  return data?.subscription_tier === 'lifetime' ? 'lifetime' : tier;
}

// Whether the account has had Gold before: an App Store trial or plan on the
// RevenueCat record, a Gold subscription on any of its Stripe customers, or a
// Gold plan RevenueCat lists for it in store, what checkout read from
// RevenueCat, which finds an App Store trial or plan from before the record
// began. store is null when RevenueCat couldn't be asked or didn't answer.
// The free week is for the first one only, so subscribing and cancelling
// inside the week can't be repeated, and an App Store trial isn't followed by
// a web one. A subscription whose first payment never went through doesn't
// count. With no customer yet there's no Stripe history to read. A record or
// Stripe read that fails throws.
async function hadGoldBefore(userId, customerId, store) {
  if (await hadAppStorePlan(userId)) return true;
  if (customerId) {
    let products = null;
    for (const id of await customersFor(userId, customerId, { strict: true })) {
      for await (const sub of customerSubscriptions(id)) {
        if (sub.status === 'incomplete' || sub.status === 'incomplete_expired') continue;
        const price = sub.items?.data?.[0]?.price;
        if (!products && mapStripePriceToTier(price?.id) === 'free') products = await goldProductIds();
        if (subscriptionTier(price, mapStripePriceToTier, products)) return true;
      }
    }
  }
  return store?.listed === true;
}

// How long checkout waits on RevenueCat before giving up. Tests shorten it.
const revenueCatRead = { timeoutMs: 3000 };
router.revenueCatRead = revenueCatRead;

// What RevenueCat says the App Store holds for the account, read once per
// checkout when REVENUECAT_SECRET_KEY is set, or null when it isn't. Like the
// record and Stripe history reads, a read that fails or takes longer than
// revenueCatRead.timeoutMs throws and checkout stops. Going on without it
// could sell a web plan to someone already paying through the App Store whose
// plan never reached the profile, and bill them twice.
async function appStoreHoldings(userId) {
  return revenueCatHoldings(userId, { timeoutMs: revenueCatRead.timeoutMs });
}

// What checkout answers with 409, each with a reason the web acts on.
//   - payment_issue, for an account whose Gold renewal is past due. Stripe is
//     still retrying it and it bills again once the card works, so a second
//     checkout could leave the account paying twice. The web sends it to the
//     billing page to update the card.
//   - has_plan, for an account that already holds Gold or Lifetime.
//   - app_store_renewing, for App Store Gold whose period has ended while
//     Apple may still renew it, as in its billing grace period, so it's
//     managed in the App Store rather than bought again on the web.
// checkout_in_progress is answered where the checkout turn is taken.
const PAYMENT_ISSUE = {
  error: "Your last Gold payment didn't go through. Update your card on the billing page in Settings to keep Gold.",
  reason: 'payment_issue',
};
const HAS_PLAN = { error: 'This account already has Gold. You can manage it from Settings.', reason: 'has_plan' };
const APP_STORE_RENEWING = {
  error: 'Your App Store subscription may still be renewing. On your iPhone, open Settings, tap your name, then Subscriptions.',
  reason: 'app_store_renewing',
};

// The unpaid Gold subscriptions on any of the account's customers, whose
// renewal retries ran out. Stripe doesn't collect one again, and it gives no
// Gold.
async function unpaidGold(userId, customerId) {
  const unpaid = [];
  let products = null;
  for (const id of await customersFor(userId, customerId, { strict: true })) {
    for await (const sub of customerSubscriptions(id)) {
      if (sub.status !== 'unpaid') continue;
      const price = sub.items?.data?.[0]?.price;
      if (!products && mapStripePriceToTier(price?.id) === 'free') products = await goldProductIds();
      if (subscriptionTier(price, mapStripePriceToTier, products)) unpaid.push(sub.id);
    }
  }
  return unpaid;
}

// Ends unpaid Gold subscriptions before a new checkout opens, so the account
// can buy again and the old subscription can't be paid alongside the new one.
// Each one's open invoices are voided, then it's cancelled. Voiding comes
// first because a cancelled subscription is no longer found as unpaid, so an
// invoice left open on it by a void that failed would be missed on the next
// try. A call that fails throws.
async function endUnpaidGold(subscriptionIds) {
  for (const id of subscriptionIds) {
    const open = [];
    for await (const invoice of everyRecord((p) => stripe.invoices.list(p), { subscription: id, status: 'open' })) open.push(invoice);
    for (const invoice of open) await stripe.invoices.voidInvoice(invoice.id);
    await stripe.subscriptions.cancel(id, { invoice_now: false, prorate: false });
  }
}

// The answer when checkout can't be sure it won't sell a second plan: a plan
// check, closing an earlier checkout or ending an unpaid subscription didn't
// finish.
const CHECK_FAILED = { error: "Checkout couldn't check this account's plan. Try again in a moment." };

// A checkout left open in another tab could still be paid and start a second
// plan, so every open checkout on the account's customers is closed before a
// new one opens. A search, list or expiry that fails throws, and checkout
// stops rather than leave an earlier checkout that can still be paid.
async function closeOpenCheckouts(userId, customerId) {
  for (const id of await customersFor(userId, customerId, { strict: true })) {
    const open = [];
    for await (const session of everyRecord((p) => stripe.checkout.sessions.list(p), { customer: id, status: 'open' })) open.push(session);
    for (const session of open) await stripe.checkout.sessions.expire(session.id);
  }
}

// Two checkout requests for one account at once could both find no plan and
// no open checkout before either opens one, and paying both would start two
// subscriptions. So an account's requests take turns, in two layers. In this
// process they queue, each waiting for the one before it, and requests for
// different accounts don't wait on each other. Across instances, which
// Railway runs side by side during a deploy and could run for good, the turn
// is a row in app_state that only one request can insert. A request that
// finds another instance holding it is turned away rather than kept waiting.
const checkoutsRunning = new Map();
const CHECKOUT_TURN_TTL_MS = 2 * 60 * 1000;

// Takes the account's turn across instances, or answers null when another
// instance holds it. A turn left by a request that died, say in a deploy, runs
// out after two minutes and is cleared here. The answer is a function that
// gives the turn back, and a turn this request no longer owns is left alone.
// A database read or write that fails throws.
async function takeSharedCheckoutTurn(userId) {
  const key = `checkout_turn:${userId}`;
  const now = Date.now();
  const { error: clearError } = await supabase.from('app_state').delete().eq('key', key).lt('value->>until', new Date(now).toISOString());
  if (clearError) throw new Error(`checkout turn clear failed: ${clearError.message}`);
  const owner = crypto.randomUUID();
  const { error } = await supabase.from('app_state').insert({ key, value: { until: new Date(now + CHECKOUT_TURN_TTL_MS).toISOString(), owner } });
  if (error?.code === '23505') return null;
  if (error) throw new Error(`checkout turn failed: ${error.message}`);
  return async () => {
    const { error: releaseError } = await supabase.from('app_state').delete().eq('key', key).eq('value->>owner', owner);
    if (releaseError) console.warn('⚠️ [Stripe] Could not give back the checkout turn, it runs out on its own:', releaseError.message);
  };
}

// Waits for the account's turn in this process, then takes it across
// instances. Answers a function that ends the turn, or null when another
// instance holds it. Throws when the database can't take it.
async function checkoutTurn(userId) {
  const before = checkoutsRunning.get(userId);
  let finish;
  const running = new Promise((resolve) => {
    finish = resolve;
  });
  checkoutsRunning.set(userId, running);
  if (before) await before;
  const endHere = () => {
    finish();
    if (checkoutsRunning.get(userId) === running) checkoutsRunning.delete(userId);
  };
  let endShared;
  try {
    endShared = await takeSharedCheckoutTurn(userId);
  } catch (e) {
    endHere();
    throw e;
  }
  if (!endShared) {
    endHere();
    return null;
  }
  return async () => {
    try {
      await endShared();
    } finally {
      endHere();
    }
  };
}

// The customer the billing page opens on: one with a Gold subscription that's
// paid up, so the plan can be managed or cancelled, then one past due, so the
// card can be fixed, then the one holding the plan, then one whose Gold
// subscription is unpaid, and last the profile's own. A subscription to
// anything else in the account doesn't count, since its customer's billing
// page can't manage Gold. Gold means a configured Gold price or another price
// on the Gold product, as in planFromStripe. With no customer on the profile,
// the account's customers are found by search, and the answer is null when
// none of them has a Gold subscription or holds a plan.
async function portalCustomerFor(userId, profileCustomerId) {
  let products = null;
  let pastDue = null;
  let unpaid = null;
  for (const id of await customersFor(userId, profileCustomerId, { strict: true })) {
    for await (const sub of customerSubscriptions(id)) {
      const rank = statusRank(sub.status);
      if (rank > 2) continue;
      const price = sub.items?.data?.[0]?.price;
      if (!products && mapStripePriceToTier(price?.id) === 'free') products = await goldProductIds();
      if (!subscriptionTier(price, mapStripePriceToTier, products)) continue;
      if (rank === 0) return id;
      if (rank === 1) pastDue = pastDue || id;
      else unpaid = unpaid || id;
    }
  }
  if (pastDue) return pastDue;
  const plan = await planForUser(userId, profileCustomerId);
  return plan?.customerId || unpaid || profileCustomerId;
}

// ============================================
// WEBHOOK — MUST use express.raw() (handled in index.js)
// ============================================

// Standalone webhook handler — mounted directly in index.js before express.json()
async function stripeWebhookHandler(req, res) {
  try {
    if (!stripe) {
      return res.status(503).send('Stripe not configured');
    }

    const sig = req.headers['stripe-signature'];
    let event;

    try {
      event = stripe.webhooks.constructEvent(req.body, sig, STRIPE_WEBHOOK_SECRET);
    } catch (err) {
      console.warn('⚠️ [Stripe Webhook] Signature verification failed:', err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    console.log(`💳 [Stripe Webhook] Event: ${event.type}`);

    switch (event.type) {
      // A delayed payment method completes the checkout first and is paid
      // later, so async_payment_succeeded is handled the same way.
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object;
        const userId = session.client_reference_id || session.metadata?.user_id;
        if (!userId || !isUUID(userId)) {
          console.warn('⚠️ [Stripe Webhook] No valid user_id in checkout session');
          break;
        }

        let tier = session.metadata?.tier || 'gold';
        let subscriptionStatus = 'active';
        let trialEnd = null;
        // What this checkout bought, for the funnel. A subscription reads its
        // price and whether it began with a free week, both set below.
        let boughtPrice = null;
        let boughtTrial = false;

        // Anything that can't be read throws, the handler answers 500 and
        // Stripe sends the event again, rather than a wrong plan being saved.
        if (session.subscription) {
          const subscription = await stripe.subscriptions.retrieve(session.subscription);
          if (subscription.status !== 'active' && subscription.status !== 'trialing') {
            // A late event for a subscription that has already ended gives no
            // plan. Only the customer is recorded.
            const { error: idError } = await supabase.from('profiles').update({ stripe_customer_id: session.customer }).eq('id', userId);
            if (idError) {
              console.error('❌ [Stripe Webhook] Failed to record the customer:', idError.message);
              return res.status(500).send('Profile update failed');
            }
            console.log(`💳 [Stripe Webhook] Checkout ${session.id} completed for a subscription that is ${subscription.status}, plan left alone`);
            break;
          }
          const price = subscription.items?.data?.[0]?.price;
          if (price?.id) {
            tier = await tierForCheckout(session, price);
          }
          boughtPrice = price;
          // Stripe keeps trial_end once the free week is over, so an event
          // handled late still counts the trial this checkout started.
          boughtTrial = Boolean(subscription.trial_end);
          subscriptionStatus = subscription.status;
          if (subscription.trial_end) {
            trialEnd = new Date(subscription.trial_end * 1000).toISOString();
          }
        } else if (session.mode === 'payment') {
          // Nothing is given until the payment has gone through.
          if (session.payment_status !== 'paid') {
            console.log(`💳 [Stripe Webhook] Checkout ${session.id} isn't paid yet (${session.payment_status}), waiting for the payment`);
            break;
          }
          // A one-time checkout without a recorded tier is lifetime only when
          // it sold a lifetime Gold price. Anything else changes no plan, and
          // neither does a lifetime payment that has since been refunded.
          if (session.metadata?.tier) {
            tier = session.metadata.tier;
          } else if (await isLifetimeCheckout(session)) {
            tier = 'lifetime';
          } else {
            console.log(`💳 [Stripe Webhook] One-time checkout ${session.id} sold no Gold plan, profile left alone`);
            break;
          }
          if (tier === 'lifetime' && !(await lifetimeStillPaid(session))) {
            console.log(`💳 [Stripe Webhook] Lifetime checkout ${session.id} is no longer paid, profile left alone`);
            break;
          }
        }
        // The funnel counts what was bought, before an account that already
        // holds lifetime keeps it below. A free week started counts as a
        // trial, anything charged now as paid. A tier that isn't Gold isn't
        // a sale.
        const boughtGold = tier !== 'free';
        const bought = {
          step: boughtTrial ? 'trial_start' : 'paid',
          plan: funnelPlan(tier, boughtPrice),
          campaign: session.metadata?.campaign,
        };
        // Written in the account's turn, which the daily reconcile takes too,
        // so a purchase landing while it checks the account isn't written over.
        const { error } = await withAccountTurn(userId, async () => {
          tier = await keepLifetime(userId, tier);
          if (tier === 'lifetime') {
            subscriptionStatus = 'active';
            trialEnd = null;
          }
          return supabase
            .from('profiles')
            .update({
              subscription_tier: tier,
              stripe_customer_id: session.customer,
              subscription_status: subscriptionStatus,
              trial_end: trialEnd,
            })
            .eq('id', userId);
        });

        // A failed write is answered 500 so Stripe sends the event again.
        if (error) {
          console.error('❌ [Stripe Webhook] Failed to update profile:', error.message);
          return res.status(500).send('Profile update failed');
        } else {
          console.log(`✅ [Stripe Webhook] checkout.session.completed: user=${userId}, tier=${tier}`);
        }
        // Counted only once the plan is saved, so an event Stripe sends again
        // after a 500 isn't counted twice. A checkout whose payment is still
        // on its way is counted when async_payment_succeeded says it went
        // through, not here as well. Waited on so the count lands before the
        // reply, and bumpFunnel never throws.
        const paymentPending = event.type === 'checkout.session.completed' && session.payment_status === 'unpaid';
        if (!paymentPending && boughtGold && firstCount(event.id)) {
          await bumpFunnel(supabase, bought);
        }
        break;
      }

      case 'customer.subscription.updated': {
        // A free week that turned into a paid plan, as this event saw it.
        // Stripe names the status it changed from in previous_attributes.
        const converted = event.data.previous_attributes?.status === 'trialing' && event.data.object?.status === 'active';
        // Events can arrive late, and a retry repeats an older one, so the
        // subscription is read again and the plan follows where it stands now.
        const subscription = await stripe.subscriptions.retrieve(event.data.object.id);
        const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
        const found = await profileForCustomer(customerId);
        if (!found) break;

        // The profile is read again and written in the account's turn, which
        // RevenueCat events take too, so an App Store renewal that lands
        // meanwhile isn't written over with free.
        const written = await withAccountTurn(found.id, async () => {
          const profile = await profileForCustomer(customerId);
          if (!profile) return true;
          // Don't downgrade lifetime users via subscription events
          if (profile.subscription_tier === 'lifetime') return true;

          // A live subscription gives Gold only when it's to a Gold price or
          // product. A Gold product Stripe can't read throws, and the event
          // comes again. A past_due one is live: Gold stays, with status
          // past_due, while Stripe retries the failed renewal, so the account
          // isn't sent back to checkout to buy a second subscription. Unpaid,
          // after the retries run out, ends it.
          const live = liveSubscriptions([subscription]).length > 0;
          const price = subscription.items?.data?.[0]?.price;
          const goldNow = live && price?.id ? (await tierForSubscriptionPrice(price)) !== 'free' : false;
          let updateData;
          if (goldNow) {
            updateData = {
              subscription_tier: 'gold',
              subscription_status: subscription.status,
              trial_end: subscription.trial_end ? new Date(subscription.trial_end * 1000).toISOString() : null,
            };
            // One Gold subscription past due doesn't stand in for a paid-up
            // plan the account also holds, as older accounts with several
            // customers can.
            if (subscription.status === 'past_due') {
              const best = await planForUser(profile.id, profile.stripe_customer_id || customerId);
              if (best && statusRank(best.status) < statusRank('past_due')) {
                updateData = { subscription_tier: best.tier, subscription_status: best.status, trial_end: best.trialEnd };
              }
            }
          } else {
            // This subscription isn't Gold now, but the account may hold
            // another plan in Stripe, so the profile gets what Stripe still holds.
            const after = await planAfterEnding(profile.id, profile.stripe_customer_id || customerId);
            if (after.tier === 'free' && appStorePlanRunning(profile)) {
              console.log(`💳 [Stripe Webhook] subscription.updated: user=${profile.id} keeps the App Store plan running to ${profile.subscription_expires_at}`);
              return true;
            }
            updateData = { subscription_tier: after.tier, subscription_status: after.status || subscription.status, trial_end: after.trialEnd };
          }
          const { error: updateError } = await supabase
            .from('profiles')
            .update(updateData)
            .eq('id', profile.id);
          if (updateError) {
            console.error('❌ [Stripe Webhook] Failed to update profile:', updateError.message);
            return false;
          }
          console.log(`✅ [Stripe Webhook] subscription.updated: user=${profile.id}, tier=${updateData.subscription_tier}, status=${subscription.status}`);
          return true;
        });
        if (!written) return res.status(500).send('Profile update failed');
        if (converted && firstCount(event.id)) await countTrialConverted(event.data.object);
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object;
        const customerId = subscription.customer;
        const found = await profileForCustomer(customerId);
        if (!found) break;

        // Read again and written in the account's turn, as above.
        const written = await withAccountTurn(found.id, async () => {
          const profile = await profileForCustomer(customerId);
          if (!profile || profile.subscription_tier === 'lifetime') return true;

          // The account may hold another plan in Stripe, a second Gold
          // subscription or lifetime, so the profile gets what Stripe still holds.
          const after = await planAfterEnding(profile.id, profile.stripe_customer_id || customerId);
          if (after.tier === 'free' && appStorePlanRunning(profile)) {
            console.log(`💳 [Stripe Webhook] subscription.deleted: user=${profile.id} keeps the App Store plan running to ${profile.subscription_expires_at}`);
            return true;
          }
          const { error: updateError } = await supabase
            .from('profiles')
            .update({ subscription_tier: after.tier, subscription_status: after.status, trial_end: after.trialEnd })
            .eq('id', profile.id);
          if (updateError) {
            console.error('❌ [Stripe Webhook] Failed to update profile:', updateError.message);
            return false;
          }
          console.log(`✅ [Stripe Webhook] subscription.deleted: user=${profile.id}, now ${after.tier}`);
          return true;
        });
        if (!written) return res.status(500).send('Profile update failed');
        break;
      }

      // A lifetime payment refunded in full, or under a chargeback, no longer
      // gives lifetime, and one whose chargeback the seller won gives it
      // back. The account's plan is worked out again from everything it
      // holds: another plan in Stripe, then what the App Store still owes it,
      // or free. A partial refund, an inquiry that isn't a chargeback yet, and
      // a payment for anything but a lifetime checkout change nothing.
      case 'charge.refunded':
      case 'charge.dispute.created':
      case 'charge.dispute.closed': {
        const object = event.data.object;
        const intentId = typeof object.payment_intent === 'string' ? object.payment_intent : object.payment_intent?.id;
        const session = intentId ? await lifetimeCheckoutFor(intentId) : null;
        if (!session) break;
        // The checkout names its account. An older one that doesn't is found
        // through its customer.
        const named = session.client_reference_id || session.metadata?.user_id;
        const sessionCustomer = typeof session.customer === 'string' ? session.customer : session.customer?.id;
        const readProfile = async () => {
          if (named && isUUID(named)) {
            return profileRead(await supabase.from('profiles').select('id, subscription_tier, stripe_customer_id').eq('id', named).single());
          }
          return sessionCustomer ? profileForCustomer(sessionCustomer) : null;
        };
        const found = await readProfile();
        if (!found) break;
        const userId = found.id || named;
        // Worked out and written in the account's turn, which RevenueCat
        // events take too, so what the App Store still owes is read as it stands.
        const written = await withAccountTurn(userId, async () => {
          const profile = await readProfile();
          if (!profile) return true;
          const plan = await planWithoutLostLifetime(userId, profile.stripe_customer_id || sessionCustomer);
          if ((profile.subscription_tier === 'lifetime') === (plan.tier === 'lifetime')) return true;
          const { error: updateError } = await supabase.from('profiles').update(profileFieldsFor(plan)).eq('id', userId);
          if (updateError) {
            console.error('❌ [Stripe Webhook] Failed to update profile:', updateError.message);
            return false;
          }
          console.log(`✅ [Stripe Webhook] ${event.type}: user=${userId}, lifetime payment ${plan.tier === 'lifetime' ? 'counts again' : 'no longer counts'}, now ${plan.tier}`);
          return true;
        });
        if (!written) return res.status(500).send('Profile update failed');
        break;
      }

      case 'checkout.session.async_payment_failed': {
        const session = event.data.object;
        console.warn(`⚠️ [Stripe Webhook] The delayed payment for checkout ${session.id} failed, no plan given`);
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        console.warn(`⚠️ [Stripe Webhook] invoice.payment_failed: customer=${invoice.customer}, amount=${invoice.amount_due}`);
        break;
      }

      default:
        console.log(`💳 [Stripe Webhook] Unhandled event: ${event.type}`);
    }

    return res.json({ received: true });

  } catch (error) {
    console.error('❌ [Stripe Webhook] Error:', error.message);
    return res.status(500).send('Webhook handler error');
  }
}

// ============================================
// CHECKOUT + VERIFY + PORTAL
// ============================================

// POST /v1/stripe/create-checkout-session
router.post('/create-checkout-session', async (req, res) => {
  let endTurn = null;
  try {
    if (!stripe) {
      return res.status(503).json({ error: 'Stripe is not configured' });
    }

    const { user_id, price_id, success_url, cancel_url } = req.body;

    if (!user_id || !isUUID(user_id)) {
      return res.status(400).json({ error: 'Valid user_id is required' });
    }
    if (!price_id) {
      return res.status(400).json({ error: 'price_id is required' });
    }

    // Checkout opens only for the account that's signed in.
    const auth = await signedInUserId(req, supabase);
    if (auth.error) return res.status(auth.status).json({ error: auth.error });
    if (auth.userId !== user_id) {
      return res.status(403).json({ error: 'That account is not the one signed in' });
    }
    const campaign = cleanCampaign(req.body.campaign);

    // Checkout only sells Gold: a configured Gold price, or another recurring
    // price on the Gold product, sold as Gold. Lifetime sells only at its
    // configured price. Anything else is turned away, since a subscription to
    // it could later be mistaken for Gold.
    let tier = mapStripePriceToTier(price_id);
    const isLifetime = isLifetimePrice(price_id);
    // The plan the funnel counts this checkout under.
    let plan = isLifetime ? 'lifetime' : price_id === STRIPE_GOLD_YEARLY_PRICE_ID ? 'yearly' : price_id === STRIPE_GOLD_MONTHLY_PRICE_ID ? 'monthly' : '';
    if (tier === 'free') {
      let price = null;
      try {
        price = await stripe.prices.retrieve(price_id);
      } catch {
        // an unknown price id
      }
      const product = typeof price?.product === 'string' ? price.product : price?.product?.id;
      const products = await goldProductIds();
      if (!product || !products.has(product) || price.type !== 'recurring') {
        return res.status(400).json({ error: 'That price is not a TroyStack Gold plan' });
      }
      tier = 'gold';
      plan = price.recurring?.interval === 'year' ? 'yearly' : price.recurring?.interval === 'month' ? 'monthly' : '';
    }

    // From the profile read to the new session, an account's requests run one
    // at a time, so a second request sees the first one's open checkout and
    // closes it, or sees its plan and answers 409. One that finds another
    // instance opening a checkout for the account is turned away.
    try {
      endTurn = await checkoutTurn(user_id);
    } catch (e) {
      console.error('❌ [Stripe] Could not take the checkout turn:', e.message);
      return res.status(500).json({ error: "Checkout didn't open. Try again in a moment." });
    }
    if (!endTurn) {
      return res.status(409).json({ error: 'A checkout for this account is already opening. Try again in a moment.', reason: 'checkout_in_progress' });
    }

    // The profile has no email column, so asking for one failed every time
    // and each checkout made a new Stripe customer. The profile is read for
    // its customer only. A missing row gets a bare one that never touches a
    // plan, and the email comes from the account. When that row can't be
    // made, checkout stops before anything is made in Stripe, since the
    // customer id would have nowhere to be saved.
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('stripe_customer_id, subscription_tier, subscription_status, subscription_expires_at')
      .eq('id', user_id)
      .single();
    if (profileError && profileError.code !== 'PGRST116') {
      console.error('❌ [Stripe] Profile lookup failed:', profileError.message);
      return res.status(500).json({ error: "Checkout didn't open. Try again in a moment." });
    }
    if (!profile) {
      const { error: createError } = await supabase.from('profiles').upsert({ id: user_id }, { onConflict: 'id', ignoreDuplicates: true });
      if (createError) {
        console.error('❌ [Stripe] Could not make the profile row:', createError.message);
        return res.status(500).json({ error: "Checkout didn't open. Try again in a moment." });
      }
    }
    // An account the profile already shows on Gold or Lifetime, from the App
    // Store as much as the web, isn't sold a second plan. Gold kept while
    // Stripe retries a failed renewal answers with the payment issue. App
    // Store Gold whose expiry has passed may have ended with its EXPIRATION
    // late or lost, and turning the account away on it would keep it out of
    // checkout for good. So RevenueCat is asked what the account holds now,
    // and the profile gets it: a plan still running, or one in Apple's billing
    // grace period, turns the account away, and checkout goes on when it's
    // free. Without REVENUECAT_SECRET_KEY nothing can tell a grace period from
    // a plan that ended, and a web plan sold during one would be billed twice
    // once Apple's retry goes through, so the account is pointed to the App
    // Store. A settle that can't finish stops checkout.
    //
    // Web Gold, a gold tier with no App Store expiry, can outlive its plan
    // when Stripe's deletion event is lost. With REVENUECAT_SECRET_KEY set,
    // the Stripe plan check and the RevenueCat read below decide it, so the
    // account isn't turned away for good. Without the key a gold tier with no
    // expiry could be an older App Store plan, so it still answers 409.
    const webGoldToCheck = profile?.subscription_tier === 'gold' && profile.subscription_status !== 'past_due' && !profile.subscription_expires_at && !!process.env.REVENUECAT_SECRET_KEY;
    if ((profile?.subscription_tier === 'gold' || profile?.subscription_tier === 'lifetime') && !webGoldToCheck) {
      if (profile.subscription_tier === 'gold' && profile.subscription_status === 'past_due') return res.status(409).json(PAYMENT_ISSUE);
      if (!appStoreGoldPastExpiry(profile)) return res.status(409).json(HAS_PLAN);
      let settled;
      try {
        settled = await syncStorePlan(user_id);
      } catch (e) {
        console.error('❌ [Stripe] Could not settle an App Store plan past its expiry:', e.message);
        return res.status(503).json(CHECK_FAILED);
      }
      if (!settled) {
        console.warn(`⚠️ [Stripe] App Store Gold for user ${user_id} is past its expiry and can't be settled without REVENUECAT_SECRET_KEY`);
        return res.status(409).json(APP_STORE_RENEWING);
      }
      if (settled.tier !== 'free') {
        if (settled.status === 'past_due') return res.status(409).json(PAYMENT_ISSUE);
        if (settled.source === 'app_store' && settled.expiresAt != null && settled.expiresAt <= Date.now()) return res.status(409).json(APP_STORE_RENEWING);
        return res.status(409).json(HAS_PLAN);
      }
    }

    // A customer an earlier checkout made for this account is used again, so
    // purchases stay together. A new one is made only when there's none.
    // An account that already holds a live web plan isn't sold a second one,
    // and one whose only Gold plan is past due gets the payment issue, since
    // Stripe still retries that subscription and it bills again once the card
    // works. A paid-up plan on another customer counts first. An unpaid one,
    // whose retries ran out, is ended before the new checkout opens. The check
    // covers the customer checkout is about to use and every other one made
    // for the account. A check that can't finish stops checkout, since a plan
    // it missed would be billed twice.
    let customerId;
    let existing = null;
    let unpaid = [];
    try {
      customerId = profile?.stripe_customer_id || (await customersFor(user_id, null, { strict: true }))[0] || null;
      if (customerId) {
        existing = await planForUser(user_id, customerId);
        if (!existing) unpaid = await unpaidGold(user_id, customerId);
      }
    } catch (e) {
      console.error('❌ [Stripe] Could not check for an existing plan:', e.message);
      return res.status(503).json(CHECK_FAILED);
    }
    if (existing?.status === 'past_due') {
      return res.status(409).json(PAYMENT_ISSUE);
    }
    if (existing) {
      return res.status(409).json(HAS_PLAN);
    }

    // An App Store plan the profile never got, a guest's purchase or one whose
    // webhook was lost, would bill alongside a web plan. So when RevenueCat
    // answers that the account holds Lifetime or a running subscription, the
    // plan goes on the profile and checkout answers 409, app_store_renewing
    // during a grace period. Only an answer from RevenueCat turns the account
    // away, and a sync that fails after it is logged while the answer stands.
    // A read that can't finish stops checkout before anything is made in Stripe.
    let store;
    try {
      store = await appStoreHoldings(user_id);
    } catch (e) {
      console.warn("⚠️ [Stripe] RevenueCat couldn't be read, so checkout stops:", e.message);
      return res.status(503).json(CHECK_FAILED);
    }
    if (store && (store.lifetime || store.until != null)) {
      try {
        await syncStorePlan(user_id);
      } catch (e) {
        console.error("❌ [Stripe] Couldn't put the App Store plan RevenueCat showed on the profile:", e.message);
      }
      const inGrace = !store.lifetime && store.until <= Date.now();
      return res.status(409).json(inGrace ? APP_STORE_RENEWING : HAS_PLAN);
    }

    // The free week is for an account's first Gold, on the web or the App
    // Store. A look back at the record or Stripe history that can't finish
    // stops checkout before anything is made in Stripe, rather than give the
    // week again. RevenueCat's answer, read above, counts when there is one.
    // With no customer yet there's no Stripe history to read.
    let firstGold = true;
    if (!isLifetime) {
      try {
        firstGold = !(await hadGoldBefore(user_id, customerId || null, store));
      } catch (e) {
        console.error('❌ [Stripe] Could not check for an earlier subscription:', e.message);
        return res.status(503).json(CHECK_FAILED);
      }
    }

    const hadCustomer = Boolean(customerId);
    if (!customerId) {
      const { data: authUser, error: authError } = await supabase.auth.admin.getUserById(user_id);
      if (authError || !authUser?.user) {
        return res.status(404).json({ error: 'User not found' });
      }
      const customer = await stripe.customers.create({
        ...(authUser.user.email ? { email: authUser.user.email } : {}),
        metadata: { supabase_user_id: user_id },
      });
      customerId = customer.id;
    }
    if (customerId !== profile?.stripe_customer_id) {
      // The customer id is how a purchase is found again later, so checkout
      // doesn't open without it saved. An update that finds no row isn't an
      // error to the database, so the saved row is asked for back. A customer
      // made just now and not saved carries the user id in its metadata, so
      // later searches still find it.
      const { data: saved, error: saveError } = await supabase
        .from('profiles')
        .update({ stripe_customer_id: customerId })
        .eq('id', user_id)
        .select('id');
      if (saveError || !saved?.length) {
        console.error('❌ [Stripe] Could not save the customer id:', saveError ? saveError.message : 'no profile row');
        return res.status(500).json({ error: "Checkout didn't open. Try again in a moment." });
      }
    }

    if (unpaid.length > 0) {
      try {
        await endUnpaidGold(unpaid);
      } catch (e) {
        console.error('❌ [Stripe] Could not end an unpaid subscription:', e.message);
        return res.status(503).json(CHECK_FAILED);
      }
      console.log(`💳 [Stripe] Ended unpaid Gold ${unpaid.join(', ')} for user ${user_id} before a new checkout`);
    }

    // A customer made just now has no open checkouts.
    if (hadCustomer) {
      try {
        await closeOpenCheckouts(user_id, customerId);
      } catch (e) {
        console.error('❌ [Stripe] Could not close an open checkout:', e.message);
        return res.status(503).json(CHECK_FAILED);
      }
    }

    const sessionParams = {
      mode: isLifetime ? 'payment' : 'subscription',
      customer: customerId,
      line_items: [{ price: price_id, quantity: 1 }],
      success_url: safeRedirect(success_url, 'https://troystack.com/settings?session_id={CHECKOUT_SESSION_ID}'),
      cancel_url: safeRedirect(cancel_url, 'https://troystack.com/settings'),
      client_reference_id: user_id,
      metadata: campaign ? { user_id, tier, campaign } : { user_id, tier },
    };

    if (isLifetime) {
      sessionParams.invoice_creation = { enabled: true };
    }

    if (!isLifetime && (firstGold || campaign)) {
      sessionParams.subscription_data = {
        ...(firstGold
          ? {
              trial_period_days: 7,
              trial_settings: {
                end_behavior: { missing_payment_method: 'cancel' },
              },
            }
          : {}),
        ...(campaign ? { metadata: { campaign } } : {}),
      };
    }

    const session = await stripe.checkout.sessions.create(sessionParams);
    // Not waited on, so a slow count never holds the checkout's URL back.
    void bumpFunnel(supabase, { step: 'checkout_open', plan, campaign });

    console.log(`💳 [Stripe] Checkout session created for user ${user_id}, tier=${tier}${!isLifetime && !firstGold ? ', no trial (had Gold before)' : ''}`);
    return res.json({ url: session.url, trial: !isLifetime && firstGold });

  } catch (error) {
    console.error('❌ [Stripe] Create checkout error:', error.message);
    return res.status(500).json({ error: error.message });
  } finally {
    if (endTurn) await endTurn();
  }
});

// POST /v1/stripe/verify-session
// The shape of a checkout id, cs_ and then letters, digits and underscores.
// The 255-character ceiling only keeps junk short.
const CHECKOUT_SESSION_ID = /^cs_[A-Za-z0-9_]{1,252}$/;
// Stripe's own cap on a checkout session id, which it enforces on retrieve.
const STRIPE_CHECKOUT_ID_MAX = 66;
router.post('/verify-session', async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({ error: 'Stripe is not configured' });
    }

    const { session_id } = req.body;
    if (!session_id || typeof session_id !== 'string') {
      return res.status(400).json({ error: 'session_id is required' });
    }
    // Stripe's checkout ids start cs_. Anything else, like the junk crawlers
    // post here, is the caller's mistake and never reaches Stripe.
    if (!CHECKOUT_SESSION_ID.test(session_id)) {
      return res.status(400).json({ error: 'That is not a checkout session id' });
    }

    let session;
    try {
      session = await stripe.checkout.sessions.retrieve(session_id, {
        expand: ['subscription'],
      });
    } catch (error) {
      // An id Stripe doesn't know is a 404, not a fault on our side.
      if (error?.code === 'resource_missing') {
        // Logged so a test id sent to the live key, or a live id sent to the
        // test key, still shows up in the logs.
        console.warn(`⚠️ [Stripe] verify-session: no such checkout session ${session_id.slice(0, 12)}...`);
        return res.status(404).json({ error: 'No such checkout session' });
      }
      // Stripe turns away a checkout id past 66 characters as an invalid
      // request. That's the caller's mistake too. A shorter id keeps a 500
      // here, so a fault on our side, like a bad expand, still shows as one.
      // Stripe's message can echo the id, so only its code and param are logged.
      if (error?.type === 'StripeInvalidRequestError' && session_id.length > STRIPE_CHECKOUT_ID_MAX) {
        console.warn(`⚠️ [Stripe] verify-session: Stripe refused the id ${session_id.slice(0, 12)}... (${session_id.length} characters, code ${error.code || 'none'}, param ${error.param || 'none'})`);
        return res.status(400).json({ error: 'That is not a checkout session id' });
      }
      throw error;
    }

    const userId = session.client_reference_id || session.metadata?.user_id;
    if (!userId || !isUUID(userId)) {
      return res.status(400).json({ error: 'No valid user_id in session' });
    }

    const subscription = session.subscription;
    const subStatus = subscription?.status;
    const isPaid = session.payment_status === 'paid';
    const isTrialing = subStatus === 'trialing';
    const isActive = subStatus === 'active';

    if (!isPaid && !isTrialing && !isActive) {
      return res.json({ success: false, reason: 'Session not yet paid or trialing' });
    }

    let tier = session.metadata?.tier || 'gold';
    let subscriptionStatus = 'active';
    let trialEnd = null;

    // This route needs no sign-in, so an old session id opened again must not
    // bring back a plan that has since ended or been refunded.
    if (subscription) {
      if (!isTrialing && !isActive) {
        return res.json({ success: false, reason: 'That subscription has ended' });
      }
      const price = subscription.items?.data?.[0]?.price;
      if (price?.id) {
        tier = await tierForCheckout(session, price);
      }
      subscriptionStatus = subscription.status;
      if (subscription.trial_end) {
        trialEnd = new Date(subscription.trial_end * 1000).toISOString();
      }
    } else if (session.mode === 'payment') {
      if (session.metadata?.tier) {
        tier = session.metadata.tier;
      } else if (await isLifetimeCheckout(session)) {
        tier = 'lifetime';
      } else {
        return res.json({ success: false, reason: 'That checkout sold no TroyStack plan' });
      }
      if (tier === 'lifetime' && !(await lifetimeStillPaid(session))) {
        return res.json({ success: false, reason: 'That purchase was refunded' });
      }
    }
    // Written in the account's turn, as the checkout webhook writes it.
    const { error } = await withAccountTurn(userId, async () => {
      tier = await keepLifetime(userId, tier);
      if (tier === 'lifetime') {
        subscriptionStatus = 'active';
        trialEnd = null;
      }
      return supabase
        .from('profiles')
        .update({
          subscription_tier: tier,
          stripe_customer_id: session.customer,
          subscription_status: subscriptionStatus,
          trial_end: trialEnd,
        })
        .eq('id', userId);
    });

    if (error) {
      console.error('❌ [Stripe Verify] Failed to update profile:', error.message);
      return res.status(500).json({ error: 'Failed to update subscription' });
    }

    console.log(`✅ [Stripe Verify] Session verified: user=${userId}, tier=${tier}, status=${subscriptionStatus}`);
    // The status tells the page whether a free week started, since only an
    // account's first Gold subscription gets one.
    return res.json({ success: true, tier, status: subscriptionStatus });

  } catch (error) {
    console.error('❌ [Stripe Verify] Error:', error.message);
    // This route needs no sign-in, so Stripe's or the database's own words
    // stay in the log and never reach the caller.
    return res.status(500).json({ error: 'Could not verify that checkout' });
  }
});

// POST /v1/stripe/customer-portal
router.post('/customer-portal', async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({ error: 'Stripe is not configured' });
    }

    const { user_id, return_url } = req.body;

    if (!user_id || !isUUID(user_id)) {
      return res.status(400).json({ error: 'Valid user_id is required' });
    }

    // The billing page shows payment details and can cancel a plan, so it
    // opens only for the account that's signed in.
    const auth = await signedInUserId(req, supabase);
    if (auth.error) return res.status(auth.status).json({ error: auth.error });
    if (auth.userId !== user_id) {
      return res.status(403).json({ error: 'That account is not the one signed in' });
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('stripe_customer_id')
      .eq('id', user_id)
      .single();

    // No profile row (PGRST116) means no customer on the profile, which the
    // search below can still make up for. Any other failure keeps this answer.
    if (profileError && profileError.code !== 'PGRST116') {
      return res.status(404).json({ error: 'No Stripe customer found for this user' });
    }

    // After older checkouts an account can have several customers, and the
    // profile may hold none of them when an older checkout's id never reached
    // it. The billing page opens on one with a subscription still billing, so
    // it can be cancelled even when lifetime sits on another, then on the one
    // that holds the plan. A profile with no customer has the account's
    // customers searched by the user id in their metadata.
    const profileCustomer = profile?.stripe_customer_id || null;
    let portalCustomer = profileCustomer;
    try {
      portalCustomer = await portalCustomerFor(user_id, profileCustomer);
    } catch (e) {
      // With no customer on the profile there's nothing to fall back on, and
      // a search that failed isn't an answer that there's none.
      if (!profileCustomer) throw e;
      console.warn('⚠️ [Stripe] Could not find the customer holding the plan:', e.message);
    }
    if (!portalCustomer) {
      return res.status(404).json({ error: 'No Stripe customer found for this user' });
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: portalCustomer,
      return_url: safeRedirect(return_url, 'https://troystack.com/settings'),
    });

    console.log(`💳 [Stripe] Customer portal session created for user ${user_id}`);
    return res.json({ url: session.url });

  } catch (error) {
    console.error('❌ [Stripe] Customer portal error:', error.message);
    return res.status(500).json({ error: error.message });
  }
});

// GET /v1/stripe/my-plan
// The web plan Stripe holds for the signed-in account. A plan bought on
// troystack.com lives in Stripe, not RevenueCat, so the iPhone app asks here
// before it treats an account with no App Store plan as free. Answers
// { plan: 'gold' | 'lifetime' | null, status, trial_end }.
router.get('/my-plan', async (req, res) => {
  try {
    const auth = await signedInUserId(req, supabase);
    if (auth.error) return res.status(auth.status).json({ error: auth.error });
    // Without Stripe the plan can't be checked, which is not the same as none.
    if (!stripe) return res.status(503).json({ error: 'Could not check the web plan' });

    const { data: profile, error } = await supabase
      .from('profiles')
      .select('stripe_customer_id')
      .eq('id', auth.userId)
      .single();
    // No profile row is a confirmed answer of no web plan. Any other failure
    // isn't, so the app hears that it couldn't be checked and leaves the
    // account alone.
    if (error && error.code !== 'PGRST116') {
      console.error('❌ [Stripe] my-plan profile lookup failed:', error.message);
      return res.status(503).json({ error: 'Could not check the web plan' });
    }
    const found = await planForUser(auth.userId, profile?.stripe_customer_id || null);
    if (!found) return res.json({ plan: null, status: null, trial_end: null });
    return res.json({ plan: found.tier, status: found.status, trial_end: found.trialEnd });
  } catch (error) {
    console.error('❌ [Stripe] my-plan error:', error.message);
    return res.status(500).json({ error: 'Could not check the web plan' });
  }
});

// GET /sync-subscription?user_id=xxx — mounted at /v1 in index.js
router.get('/sync-subscription', async (req, res) => {
  try {
    const { user_id } = req.query;

    if (!user_id || !isUUID(user_id)) {
      return res.status(400).json({ error: 'Valid user_id is required' });
    }

    const { data: profile, error } = await supabase
      .from('profiles')
      .select('subscription_tier, subscription_status, stripe_customer_id')
      .eq('id', user_id)
      .single();

    if (error || !profile) {
      return res.status(404).json({ error: 'User not found' });
    }

    let tier = profile.subscription_tier || 'free';
    let status = profile.subscription_status || null;

    // The iPhone app writes its own tier to the profile, and when RevenueCat
    // has nothing for someone it writes free, even over Gold or Lifetime they
    // paid for on the web. Stripe is the record for web plans, so a free
    // profile with a live subscription or a paid lifetime purchase gets it
    // back here. The answer only changes once the profile update succeeds.
    if (tier === 'free' && stripe) {
      try {
        const restored = await planForUser(user_id, profile.stripe_customer_id || null);
        if (restored) {
          // A profile that lost its customer id gets back the one holding the plan.
          const { error: updateError } = await supabase
            .from('profiles')
            .update({
              subscription_tier: restored.tier,
              subscription_status: restored.status,
              trial_end: restored.trialEnd,
              ...(profile.stripe_customer_id ? {} : { stripe_customer_id: restored.customerId }),
            })
            .eq('id', user_id);
          if (updateError) {
            console.error(`[Sync Subscription] Could not restore ${restored.tier} for ${user_id}:`, updateError.message);
          } else {
            tier = restored.tier;
            status = restored.status;
            console.log(`🔁 [Sync Subscription] Restored ${tier} from Stripe for ${user_id}`);
          }
        }
      } catch (healErr) {
        console.error('[Sync Subscription] Stripe check failed:', healErr.message);
      }
    }

    return res.json({
      user_id,
      subscription_tier: tier,
      subscription_status: status,
    });

  } catch (error) {
    console.error('❌ [Sync Subscription] Error:', error.message);
    return res.status(500).json({ error: 'Failed to fetch subscription status' });
  }
});

// ============================================
// DAILY RECONCILE
// ============================================

// Web Gold whose Stripe deletion never arrived stays Gold until a webhook or
// a checkout settles it. Once a day every Gold profile with a Stripe customer
// is checked against Stripe and gets the plan Stripe holds now. A profile the
// App Store may be paying for is left to the RevenueCat webhook: one with an
// App Store expiry, one whose RevenueCat record still holds a plan, or one
// RevenueCat itself lists a running plan for or can't be asked about. An
// account Stripe can't be read for is skipped and tried the next day. Past
// maxEndings in one run the rest are left alone and the run says so, since
// that many lost deletions on one day means a setting is wrong, not Stripe.
// One run a UTC day: the first to claim the day's row in app_state runs, so
// the limit holds when a deploy puts two instances on the 9:40 schedule.
// A run that dies partway leaves the day claimed and the next day picks up.
const RECONCILE_PAGE = 500;
async function reconcileWebGold({ maxEndings = 10, now = new Date() } = {}) {
  const result = { checked: 0, ended: 0, updated: 0, skipped: 0, failed: 0, stopped: false };
  if (!stripe) return result;
  const day = now.toISOString().slice(0, 10);
  const { error: claimError } = await supabase
    .from('app_state')
    .insert({ key: `stripe_reconcile_cron_fire_${day}`, value: JSON.stringify({ count: 1, last_fired: now.toISOString() }) });
  if (claimError) {
    if (claimError.code === '23505') {
      console.log(`🔁 [Stripe Reconcile] ${day} already ran, skipping`);
      return { ...result, alreadyRan: true };
    }
    throw new Error(`Run claim failed: ${claimError.message}`);
  }
  const candidates = [];
  for (let from = 0; ; from += RECONCILE_PAGE) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id')
      .eq('subscription_tier', 'gold')
      .not('stripe_customer_id', 'is', null)
      .order('id')
      .range(from, from + RECONCILE_PAGE - 1);
    if (error) throw new Error(`Profile list failed: ${error.message}`);
    candidates.push(...(data || []).map((row) => row.id));
    if (!data || data.length < RECONCILE_PAGE) break;
  }

  for (const userId of candidates) {
    result.checked += 1;
    try {
      const outcome = await withAccountTurn(userId, async () => {
        const profile = profileRead(await supabase
          .from('profiles')
          .select('subscription_tier, subscription_status, trial_end, stripe_customer_id, subscription_expires_at')
          .eq('id', userId)
          .single());
        if (!profile || profile.subscription_tier !== 'gold' || !profile.stripe_customer_id) return 'skipped';
        if (profile.subscription_expires_at) return 'skipped';
        const plan = await planForUser(userId, profile.stripe_customer_id);
        if (!plan) {
          if (await appStorePlanOnRecord(userId)) return 'skipped';
          // Gold with no App Store expiry can still be an older App Store plan
          // the record never saw, so RevenueCat is asked before it ends.
          // Without REVENUECAT_SECRET_KEY it can't be, and the plan stays.
          const store = await revenueCatHoldings(userId, { timeoutMs: revenueCatRead.timeoutMs });
          if (!store || store.lifetime || Math.max(store.until ?? 0, store.graceUntil ?? 0) > Date.now()) return 'skipped';
          if (result.ended >= maxEndings) {
            result.stopped = true;
            return 'skipped';
          }
        } else if (plan.tier === profile.subscription_tier && (plan.status ?? null) === (profile.subscription_status ?? null) && (plan.trialEnd ?? null) === (profile.trial_end ?? null)) {
          return 'skipped';
        }
        const fields = plan
          ? { subscription_tier: plan.tier, subscription_status: plan.status ?? null, trial_end: plan.trialEnd ?? null }
          : { subscription_tier: 'free', subscription_status: null, trial_end: null };
        const { error } = await supabase.from('profiles').update(fields).eq('id', userId);
        if (error) throw new Error(`Profile update failed: ${error.message}`);
        console.log(`🔁 [Stripe Reconcile] user=${userId} ${profile.subscription_tier}/${profile.subscription_status} -> ${fields.subscription_tier}/${fields.subscription_status}`);
        return plan ? 'updated' : 'ended';
      });
      result[outcome] += 1;
    } catch (e) {
      result.failed += 1;
      console.error(`❌ [Stripe Reconcile] user=${userId} not checked:`, e.message);
    }
  }
  if (result.stopped) console.error(`❌ [Stripe Reconcile] Stopped ending plans after ${maxEndings} in one run. Check the Gold price settings before the next run.`);
  return result;
}
router.reconcileWebGold = reconcileWebGold;

router.resetCountedEvents = () => countedEvents.clear();
module.exports = router;
module.exports.stripeWebhookHandler = stripeWebhookHandler;
// The RevenueCat webhook lives in its own module. index.js still imports it from here.
module.exports.revenueCatWebhookHandler = require('./revenuecat-webhook').revenueCatWebhookHandler;
