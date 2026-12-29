# TroyStack API — Codebase Reference

> **Standing instruction:** If any task creates, deletes, or moves files, routes, or database columns, update this file before committing.

Express 5 REST API powering the TroyStack precious metals portfolio app. Deployed on Railway. Database on Supabase (PostgreSQL). Node >=20.

---

## 1. API Routes

### src/index.js
- **Purpose:** Express app entry point. CORS, middleware, route mounting, 21 cron jobs (three run only when their API key is set)
- **Exports:** None (starts server)
- **Dependencies:** All route/service/middleware modules, dotenv, express, cors, helmet, node-cron
- **Last modified:** 2026-11-07

### src/routes/prices.js
- **Purpose:** Live and historical precious metals spot prices
- **Exports:** Express router
- **Dependencies:** supabase, axios, price-fetcher, etf-prices, historical-prices.json
- **Last modified:** 2026-02-23

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/prices | Public | Current spot prices (Au, Ag, Pt, Pd) with daily % change |
| GET | /v1/prices/history | Public | Historical price data; params: metal, range (1M–ALL), maxPoints |
| GET | /v1/historical-spot | Public | Single-date spot lookup with 5-tier fallback (price_log → ETF → MetalPriceAPI → MacroTrends) |
| POST | /v1/historical-spot-batch | Public | Batch date lookup (max 100 dates) |
| GET | /v1/prices/composite | Public | TroyStack Composite Spot Price — median of 3 sources with spread%, confidence, source detail |

### src/routes/market-intel.js
- **Purpose:** Precious metals news headlines from intelligence briefs + breaking alerts
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-02-19

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/market-intel | Public | News headlines; params: limit, metal, category |
| GET | /v1/market-intel/categories | Public | Fixed category list |

### src/routes/vault-watch.js
- **Purpose:** COMEX warehouse inventory data
- **Exports:** Express router
- **Dependencies:** supabase, comex-scraper
- **Last modified:** 2026-02-20

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/vault-watch | Public | Latest COMEX inventory; optional metal filter or days history |
| GET | /v1/vault-watch/history | Public | Historical vault data; params: metal, days |
| POST | /v1/vault-watch/refresh | Admin (INTELLIGENCE_API_KEY) | Manual COMEX scrape trigger |

### src/routes/speculation.js
- **Purpose:** What-if price scenario calculator
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-02-18

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/speculation | Public | Target price multipliers; params: silver, gold, platinum, palladium |

### src/routes/portfolio.js
- **Purpose:** Authenticated portfolio summary with live valuation
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-02-18

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/portfolio | Bearer token | Portfolio summary: total_value, cost, unrealized P/L, per-metal breakdown |

### src/routes/analytics.js
- **Purpose:** Cost basis and allocation analysis
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-02-18

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/analytics | Bearer token | Per-metal: avg cost, break-even, unrealized P/L, purchase dates |

### src/routes/holdings.js
- **Purpose:** CRUD for user precious metals holdings
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-02-18

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/holdings | Bearer token | List holdings; params: metal, limit, offset |
| POST | /v1/holdings | Bearer token | Add holding: metal, weight, quantity, purchase_price |

### src/routes/intelligence.js
- **Purpose:** AI daily briefs, portfolio intelligence, news generation
- **Exports:** Router + `runIntelligenceGeneration()`, `generateDailyBrief(userId)`, `generatePortfolioIntelligence(userId)`
- **Dependencies:** supabase, axios, price-fetcher, Gemini API
- **Last modified:** 2026-04-07

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/daily-brief | Public (UUID) | Get today's daily brief for user |
| POST | /v1/daily-brief/generate | Public (UUID, Gold tier) | Generate fresh daily brief |
| POST | /v1/daily-brief/regenerate | Public (UUID) | Force-regenerate brief |
| POST | /v1/intelligence/generate | Admin (INTELLIGENCE_API_KEY) | Trigger intelligence generation |
| POST | /v1/advisor/chat | Public (UUID) | AI advisor chat |
| GET | /v1/portfolio-intelligence | Public (UUID) | Get portfolio intelligence |
| POST | /v1/portfolio-intelligence/generate | Public (UUID) | Generate portfolio intelligence |

### src/routes/troy-chat.js
- **Purpose:** Troy AI chatbot — persistent conversations, TTS, STT, preview detection
- **Exports:** Express router
- **Dependencies:** supabase, axios, number-to-words, multer, price-fetcher, Gemini API
- **Last modified:** 2026-11-07

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/troy/conversations | Public (UUID) | Create conversation |
| GET | /v1/troy/conversations | Public (UUID) | List conversations |
| GET | /v1/troy/conversations/:id | Public (UUID) | Get conversation + messages |
| DELETE | /v1/troy/conversations/:id | Public (UUID) | Delete conversation |
| POST | /v1/troy/conversations/:id/messages | Public (UUID, quota) | Send message to Troy (3/day free, 30/day Gold) |
| POST | /v1/troy/speak | Public (UUID, Gold tier) | TTS via ElevenLabs — streams audio/mpeg, 4000 char limit, voice cap |
| POST | /v1/troy/transcribe | Public (UUID) | STT via OpenAI Whisper — multipart audio upload, voice cap |
| GET | /v1/podcast/feed.xml | Public | Podcast RSS feed for "The Stack Signal: Daily Gold & Silver Brief" — RSS 2.0 + iTunes tags (item `itunes:title` mirrors `title`) from `podcast_episodes`, 10-min in-memory cache. Show notes lead with the date line and the episode AI disclosure, and the channel description ends with the show-level one (Apple Podcasts guideline 1.11). Lives in `src/routes/podcast.js` |

Troy's fixed persona and knowledge prompt sections live in `src/services/troy-prompt.js` (`TROY_PERSONA`, `TROY_KNOWLEDGE`), shared with the visitor chat below. They were moved there byte for byte.

Both the signed-in chat and the visitor chat add the day's market context from `src/services/troy-context.js` to the dynamic part of the prompt: the date and time, each metal's move today, Troy's latest Stack Signal and the newest Signal headlines, so Troy can say what moved metals.

### src/routes/troy-ask.js
- **Purpose:** Troy for visitors on troystack.com who haven't signed in. Single answers, no saved history; the page sends back the last few turns for context
- **Exports:** `createTroyAskRouter({ llm, getPrices, getIntel, getMarket, now, env })`, `cleanHistory()`, `visitorBlock()`
- **Dependencies:** troy-llm, troy-prompt, daily-budget, price-fetcher, intelligence-scraper, troy-context (wired in index.js)
- **Last modified:** 2026-11-07

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/troy/ask | Public (per-visitor cap) | `{ message (max 500), history? [{role, content}] }` returns `{ reply, questionsUsed, questionsLimit, resetsAt }`. 429 past the cap, 503 when the daily budget is spent or no model is set, 502 when the model fails |
| GET | /v1/troy/ask/status | Public | `{ questionsUsed, questionsLimit, resetsAt }` for the calling visitor |

- Visitors are keyed by IP the way the public limiter keys them, `TROY_ASK_LIMIT` answers (default 3) per rolling 24 hours. A failed or empty answer hands the question back.
- `TROY_ASK_DAILY_BUDGET` (default 200) caps answers across all visitors per UTC day. Both counters are in memory and reset on restart.

**Key functions:**
- `detectPreviewContent(response, contextData)` — returns preview type: portfolio, purchasing_power, cost_basis, chart (ratio/spot_price), dealer_link
- `sanitizeTTSText(text)` — preprocesses text for natural TTS: markdown removal, abbreviation expansion, number-to-words conversion, slash patterns, acronyms, URL removal
- `getQuotaStatus(userId, tier)` — checks daily question quota

**Constants:**
- `PURCHASING_POWER_BENCHMARKS` — today's values (oil $70/bbl, gas $3.50/gal, rent $1800/mo, labor $30/hr) + 1971 Nixon Shock values (gold $35, silver $1.29, oil $3.60, gas $0.36, rent $150, labor $3.60)

**contextData fields injected into system prompt:**
- `holdings`, `totalValue`, `totalCost`, `totalGain`, `totalGainPercent`
- `goldPrice`, `silverPrice`, `goldSilverRatio`
- `purchasingPower` — today's comparisons (barrels of oil, gallons of gas, months of rent, hours of labor)
- `purchasingPowerComparison` — 1971 vs today for user's actual gold/silver holdings (oz, 1971 value, today value, barrels/gallons then vs now, multiplier ratio)

### src/routes/scan-receipt.js
- **Purpose:** AI receipt scanning via Gemini vision
- **Exports:** Express router
- **Dependencies:** axios, multer (memory only), Gemini API
- **Last modified:** 2026-02-23

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/scan-receipt | Authenticated | Scan receipt image → extract holdings data |

### src/routes/scan-usage.js
- **Purpose:** Track receipt scan usage limits (5/30 days free)
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-02-19

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/scan-status | Public | Check scan quota; params: userId or rcUserId |
| POST | /v1/increment-scan | Public | Increment scan count |

*Note: Intentionally accepts RevenueCat anonymous IDs ($RCAnonymousID) — this is by design.*

### src/routes/push.js
- **Purpose:** Push notification management, price alerts, notification preferences, audit
- **Exports:** Router + `sendPush()`, `sendBatchPush()`, `isValidExpoPushToken()`, `isDeviceId()`
- **Id checks:** price alert routes refuse a `device_id` outside `[A-Za-z0-9_-]{1,100}` and an alert `id` that isn't a UUID, since the values go into PostgREST `or()` filters. `price-alert-checker.js` applies the same checks before it looks up a push token.
- **Dependencies:** expo-server-sdk, supabase
- **Last modified:** 2026-04-07

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/push/register | Public | Register/update Expo push token (UUID validated) |
| DELETE | /v1/push/delete | Public | Delete push token |
| POST | /v1/push/price-alerts | Public | Create/update price alert |
| GET | /v1/push/price-alerts | Public | Get user's price alerts |
| PATCH | /v1/push/price-alerts/:id | Public | Update alert |
| DELETE | /v1/push/price-alerts/:id | Public | Delete alert |
| DELETE | /v1/push/price-alerts | Public | Delete all alerts for user/device |
| GET | /v1/push/notification-preferences | Public (UUID) | Get notification preferences |
| POST | /v1/push/notification-preferences | Public (UUID) | Update notification preferences |
| POST | /v1/push/breaking-news | Admin (INTELLIGENCE_API_KEY) | Send breaking news push to all users |
| GET | /v1/push/audit-user-ids | Admin (INTELLIGENCE_API_KEY) | Scan tables for non-UUID user_id contamination |

### src/routes/stripe.js
- **Purpose:** Stripe billing
- **Exports:** Router + `stripeWebhookHandler`, and `revenueCatWebhookHandler` passed through from revenuecat-webhook.js for index.js
- **Dependencies:** stripe SDK, supabase
- **Last modified:** 2026-11-07
- **Redirects:** each checkout URL falls back on its own. A success or cancel URL that's missing, or whose origin `safeRedirect` doesn't allow (a TroyStack site in `SITE_ORIGINS`, a troystack-webapp Vercel preview, or localhost outside production), goes to `https://troystack.com/settings`, and success adds `?session_id={CHECKOUT_SESSION_ID}`. The billing portal's fallback return is the same page.
- **Checks:** `lib/stripe-checks.js` holds the sign-in, redirect, campaign and plan checks the routes use. A subscription gives a plan while it's active, trialing or past_due: Gold stays through Stripe's retries of a failed renewal, as Apple keeps a subscriber through its billing grace period, so the account isn't sent back to checkout to start a second subscription that bills alongside the first. Unpaid, once the retries run out, gives nothing. Wherever one subscription or customer is picked over others, for the plan, checkout, the billing page or a subscription update, a paid-up one (active or trialing) counts before one past due, and one past due before one unpaid, so a failing or dead subscription never stands in for a paid-up plan the account also holds, as older accounts with several customers can. The checkout webhook and verify-session leave a profile alone for a one-time checkout with no recorded tier that sold no lifetime Gold price.
- **App Store plans that end:** `planAfterEnding` is handed to the RevenueCat webhook with `setWebPlanCheck`, so an App Store expiry or refund leaves a plan bought on the web in place. A profile with no customer id is checked too, through the same customer search.
- **Sync:** GET /v1/sync-subscription answers the plan for a user. A free profile with a paid lifetime checkout that wasn't refunded in full or lost in a dispute, or a live subscription to a Gold price or product, gets its plan restored, since the iPhone app writes free when RevenueCat has nothing. Every completed checkout and every subscription is paged through, across every Stripe customer made for the account, found by search even when the profile has no customer id, which the profile then gets back. A one-time checkout with no recorded tier counts only when its line items show the lifetime price or a one-time Gold price. Lifetime wins over a subscription. The answer changes only when the profile update succeeds.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/webhooks/stripe | Signature | Stripe webhook (checkout, subscription updates). Subscription updates and deletions, and lifetime refunds and disputes, read the profile again and write it in the account's RevenueCat turn (`withAccountTurn`), so an App Store renewal that lands meanwhile isn't written over with free. A checkout on another Gold-product price is saved as Gold. If the Gold product can't be read, the tier the checkout recorded stands, or the handler answers 500 so Stripe sends the event again. A checkout for a subscription that has already ended records only the customer, a lifetime payment refunded in full or under a chargeback (a dispute that's needs_response, under_review or lost, not an inquiry) gives no plan, and a lifetime profile stays lifetime. When a subscription ends, or a live one isn't to a Gold price, the profile gets the plan Stripe still holds for the account, or free, unless RevenueCat's `subscription_expires_at` is still ahead, which means an App Store plan is running and the tier stays. A subscription event for a customer the profile no longer holds finds the account through the customer's metadata. `customer.subscription.updated` reads the subscription again and follows where it stands now, so a late or retried event can't bring back a plan that ended, and an update that puts one Gold subscription past due leaves the profile on a paid-up one the account also holds. `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed` for a lifetime checkout's payment work the account's plan out again, from another plan in Stripe, then an App Store plan on the RevenueCat record (lifetime, or a subscription whose period is ahead, written with its expiry, and `trialing` with `trial_end` while that period is a free trial), or free: a full refund or a chargeback drops lifetime, and a won dispute gives it back. A partial refund, an inquiry, and a payment for anything else change nothing. The checkout names its account, or an older one is found through its customer. The Stripe webhook needs those three events turned on in the dashboard. A one-time checkout gives nothing until `payment_status` is paid, and `checkout.session.async_payment_succeeded` is handled like a completed checkout (`async_payment_failed` is logged). A profile read or write that fails answers 500 so Stripe retries; no matching row is an answer, not a failure |
| POST | /v1/stripe/create-checkout-session | Bearer (Supabase session, must match user_id) | Create Stripe checkout. The price must be a configured Gold price or another recurring price on the Gold product (sold as Gold), or it answers 400. Lifetime sells only at its configured price. An account that already holds a live web plan gets 409 with `reason: 'has_plan'`, checked on the customer checkout is about to use and every other one made for the account, and so does one whose profile already shows Gold or Lifetime from the App Store. App Store Gold whose `subscription_expires_at` has passed is settled first with `syncStorePlan` from revenuecat-webhook.js, which asks RevenueCat, so an EXPIRATION that's late or lost can't keep the account out for good: a plan still running answers 409 `has_plan`, one in Apple's billing grace period answers 409 `app_store_renewing` with a message pointing to the iPhone's subscription settings, and otherwise the profile gets what the account still holds and checkout goes on when that's free. Without `REVENUECAT_SECRET_KEY` it isn't settled and answers 409 `app_store_renewing`, since a web plan sold during a grace period would be billed twice once Apple's retry goes through. A settle that can't finish answers 503. A customer an earlier checkout made for the account (found by `metadata.supabase_user_id`) is used again, a new one carries the account's email, and checkout doesn't open if the customer id can't be saved or the save finds no profile row. The 7-day trial is for the account's first Gold only (a subscription whose first payment never went through doesn't count, and an App Store trial or plan on the RevenueCat record does, even with no Stripe customer yet, as does any Gold plan RevenueCat lists for the account when `REVENUECAT_SECRET_KEY` is set), and the answer's `trial` says whether this checkout has it. A look back at the App Store record or the Stripe history that can't finish answers 503 before anything is made in Stripe rather than give the week again. With `REVENUECAT_SECRET_KEY` set, every checkout asks RevenueCat once, after the web plan check, what the App Store holds for the account: Lifetime or a running subscription the profile never got goes on the profile with `syncStorePlan` and answers 409 `has_plan`, or `app_store_renewing` during a grace period, even when that sync fails. Web Gold, a gold tier with no App Store expiry and no payment issue, can outlive its plan when Stripe's deletion event is lost, so with `REVENUECAT_SECRET_KEY` set the profile alone doesn't turn the account away and the Stripe plan check and the RevenueCat read decide it. Without the key it answers 409 `has_plan`, since it could be an older App Store plan. If RevenueCat fails or takes longer than three seconds, checkout answers 503 before anything is made in Stripe, since going on could sell a web plan to someone already paying through the App Store whose plan never reached the profile. Without `REVENUECAT_SECRET_KEY` there's no read and checkout goes on. An account whose Gold renewal is past due, a past_due subscription on any of its customers with no paid-up one beside it, or a Gold profile with status past_due, gets 409 with `reason: 'payment_issue'` and a message pointing it to the billing page to update the card, since Stripe still retries that subscription and it bills again once the card works. An unpaid Gold subscription, whose retries ran out and which Stripe won't collect again, doesn't turn the account away: its open invoices are voided and then it's cancelled before the new checkout opens, so it can't be paid alongside the new plan, and a void or cancel that fails answers 503. Open checkouts on the account's customers are expired before a new one opens. A plan check that can't finish, or an open checkout that can't be listed or expired, answers 503 with a try-again message instead of opening a checkout, since a plan or a payable checkout it missed could bill the account twice. Overlapping requests for one account run one after the other, from the profile read through the new session, so the second closes the first one's checkout or answers 409. They queue in the process, and across instances, as during a Railway deploy, the turn is an `app_state` row, `checkout_turn:{userId}`, that only one request can insert: a request that finds another instance holding it gets 409 with `reason: 'checkout_in_progress'`, a turn left by a request that died runs out after two minutes, and a turn that can't be taken answers 500 before anything is made in Stripe. The profile is read for `stripe_customer_id` only (it has no email column); a missing row gets a bare `{ id }` row, and when that row can't be made checkout answers 500 before anything is made in Stripe. Redirect URLs must be on a TroyStack site; optional `campaign` is stored on the session and subscription, so Stripe shows where each checkout started. The web app sends its `webapp-*` surface tokens, and troystack.com's free-week links send `site-*` ones such as `site-pricing` and `site-signal`. Anything outside lowercase letters, digits and dashes, or over 40 characters, is dropped |
| POST | /v1/stripe/verify-session | Public (session id) | Verify checkout completion. Answers `{ success, tier, status }`, where `status` is `trialing` during a free week. A subscription that has ended or a lifetime payment that was refunded or lost in a dispute answers `success: false` and writes nothing. An id that isn't a `cs_` checkout id of 255 characters or fewer answers 400 without calling Stripe, and one Stripe doesn't know answers 404 |
| POST | /v1/stripe/customer-portal | Bearer (Supabase session, must match user_id) | Stripe billing portal, opened on a customer with a paid-up Gold subscription (a configured Gold price or another price on the Gold product, active or trialing, while a subscription to anything else doesn't count) so it can be managed or cancelled even when lifetime sits on another customer, then on one with a Gold subscription past due, so the card can be fixed, then on the customer that holds the account's plan, then on one whose Gold subscription is unpaid, and last on the profile's own. A profile with no `stripe_customer_id`, or no row, has the account's customers searched by `metadata.supabase_user_id`, and the route answers 404 when none is found, or 500 when that search fails; return_url must be on a TroyStack site |
| GET | /v1/stripe/my-plan | Bearer (Supabase session) | The web plan Stripe holds for the signed-in account: `{ plan: 'gold' \| 'lifetime' \| null, status, trial_end }`. The iPhone app asks before it treats an account with no App Store plan as free. A past_due subscription answers `gold` with status `past_due` while Stripe retries, unless a paid-up Gold subscription on any of the account's customers answers first. A profile with no `stripe_customer_id` has the account's customers searched by `metadata.supabase_user_id`, and a search that finds none is kept ten minutes. A failed profile lookup, Stripe not configured, a failed search, a Gold price Stripe can't read, or a Stripe history longer than the 1,000 records it reads answers non-2xx, never `plan: null`. Never writes |
| GET | /v1/sync-subscription | Public (UUID) | Sync subscription status |

### src/routes/revenuecat-webhook.js
- **Purpose:** App Store purchases from RevenueCat land on profiles. Once migration 006 is on, this webhook and its sync route are the only ways an App Store plan reaches profiles.
- **Exports:** `revenueCatWebhookHandler`, `revenueCatSyncHandler`, `setWebPlanCheck` for stripe.js to hand in its Stripe plan check, `appStorePlanOnRecord` and `hadAppStorePlan` for stripe.js to read the App Store record, `revenueCatHoldings` for checkout to ask RevenueCat what the App Store holds and has held for the account, `syncStorePlan` for checkout to put that on the record and profile, plus `applyEvent`, `mapProductToTier` and `authorized` for tests
- **Dependencies:** supabase, RevenueCat's REST API with `REVENUECAT_SECRET_KEY`, and the Stripe check handed in with `setWebPlanCheck`
- **Last modified:** 2026-11-07

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/webhooks/revenuecat | `Authorization` matching `REVENUECAT_WEBHOOK_SECRET` | RevenueCat purchase webhook |
| POST | /v1/revenuecat/sync | Bearer (Supabase session) | Reads the signed-in account's subscriber from RevenueCat's REST API (`GET https://api.revenuecat.com/v1/subscribers/{id}`) and writes the plan it holds, alongside any web plan. The app calls it after `Purchases.logIn` and after a restore, since a guest's purchase or one a restore moved reaches no webhook under the account's id. Answers `{ success, tier, expires_at }`, 401 without a session, 503 until `REVENUECAT_SECRET_KEY` is set and stripe.js has handed in its web plan check, and 500 when RevenueCat or the database can't be read. A subscription RevenueCat shows in its free trial (`period_type` trial) is written `trialing` with `trial_end`, as a grant is, and one in Apple's billing grace period keeps Gold with the period's own end in `subscription_expires_at`. A subscription whose period still runs is picked over one that's only in its grace period. Plans come from the subscriber's `entitlements`, the way the app reads them, since RevenueCat ends an entitlement on a refund or a revoked family share while a lifetime purchase stays listed under `non_subscriptions`: Lifetime from an entitlement named for lifetime or granted by a lifetime product, with no expiry or one still ahead, and Gold from the `Gold` entitlement, the legacy `Silver` one, or one a Gold product grants, while its period or grace period runs, whatever the product behind it is called. A subscription whose product is a Gold one counts too, so one still running behind a lifetime entitlement stays on record, and the running period's purchase time goes on the record as `subscriptionPurchasedAt`. A temporary grant that's still running is left alone. Mounted with the authenticated limiter |

- Refuses every call with 503 when `REVENUECAT_WEBHOOK_SECRET` isn't set, and 401 when the header doesn't match. The header may carry the secret with or without `Bearer `.
- Events and syncs for one account take turns across every instance, through an `app_state` row, `revenuecat_turn:{userId}`, that only one request can insert. Each reads the profile and the purchase record and then writes them, so two at once could write over each other: an expiry clearing a renewal that landed meanwhile, or a lifetime refund and a renewal each keeping half of the other's change. A turn left by a request that died runs out after two minutes, and a request that can't get the turn within five seconds answers 500, so RevenueCat sends the event again.
- INITIAL_PURCHASE, RENEWAL, PRODUCT_CHANGE (by `new_product_id`), UNCANCELLATION, NON_RENEWING_PURCHASE (the one-time lifetime), SUBSCRIPTION_EXTENDED and REFUND_REVERSED set the tier from the product, gold or lifetime, with `subscription_status` `active`, or `trialing` with `trial_end` at the trial's end when RevenueCat's `period_type` is TRIAL. That's how the Stripe side writes them, and the queries that count paying subscribers look for `active`. A subscription never replaces lifetime, but while lifetime holds it's kept on record. A subscription grant whose expiry has already passed gives nothing back, a reversed refund included, since that period is over and RevenueCat retries failed deliveries and can send events out of order.
- TEMPORARY_ENTITLEMENT_GRANT, sent when RevenueCat can't validate a purchase with the store, names no product. A profile without a plan gets gold with `subscription_status` `temporary_grant`, expiring a day after the event. The INITIAL_PURCHASE that follows a validation sets the real tier and status `active`, and an EXPIRATION ends a temporary grant whatever product it names. A grant delivered or retried after its day is over gives nothing, since nothing would come later to end it and routes that check only the tier would give Gold. Neither does one sent again after the EXPIRATION that ended it, whose event time the record keeps as `temporaryEndedAt`. An EXPIRATION from before the grant began is an older one sent again late, so it's judged like any other expiry rather than ending the grant.
- CANCELLATION with `cancel_reason` CUSTOMER_SUPPORT is a refund and ends what was refunded now. Any other CANCELLATION only records the expiry date, unless it's for a subscription purchase older than the newest one on record: that one came late, and its older expiry would let that period's EXPIRATION end the current one. Each purchase the webhook records keeps its `purchased_at_ms` in `app_state` under `revenuecat_grant:{userId}` when it's the newest of its kind, as `subscriptionPurchasedAt` or `lifetimePurchasedAt`, and a subscription refund for an older subscription purchase arrived late, after a newer period began, so it ends nothing. The refund's own `expiration_at_ms` can't tell, since RevenueCat sets it to the time of the refund. A refund that ends access, lifetime included, also keeps the refunded purchase's `purchased_at_ms` for its kind, as `subscriptionEndedAt` or `lifetimeEndedAt` (the later one stays), and any grant of that kind but REFUND_REVERSED for that purchase or an older one then gives nothing back. REFUND_REVERSED clears its kind's end when it's for that purchase or a later one, and keeps its event time for its kind, as `subscriptionReversedAt` or `lifetimeReversedAt`, so a refund of either kind whose event is older than the latest reversal for its kind is the one that reversal undid, sent again, and ends nothing. A subscription grant whose `purchased_at_ms` is older than the newest subscription purchase on record is a delayed or retried event for a period that's been replaced, so it gives nothing back and can't pull `subscription_expires_at` back, while one with the same purchase time, like an UNCANCELLATION or SUBSCRIPTION_EXTENDED for the current period, still applies. Lifetime grants (NON_RENEWING_PURCHASE or a lifetime product) aren't held to that, and neither is REFUND_REVERSED, since the account may have bought again after the refund and that newer purchase may since have been refunded or run out. The two kinds never judge each other, so a lifetime purchase can't make a subscription's refund look late, and a subscription's refund can't hold back a lifetime purchase delivered late.
- The profile carries the subscription period on record, so a reversed refund for an older purchase leaves a later running period's expiry and trial in place. BILLING_ISSUE puts the end of Apple's grace period on record when the event names one for the period on record, or for the event's own period when the record has none, so another plan ending during the grace period, a web plan deleted or a lifetime purchase refunded, doesn't leave the account free while Apple still owes it Gold.
- Where an event writes both the record and the profile, the record goes first. A retry's checks read the profile, which the failed write left as it was, or parts of the record its own record write doesn't change the answer to, so when the profile write fails and RevenueCat sends the event again, the retry takes the same path and finishes. The EXPIRATION that ends a temporary grant records `temporaryEndedAt` first for the same reason, so the grant sent again can't bring Gold back however the first try failed.
- The same record keeps what the App Store still owes the account: `subscriptionUntil`, the latest subscription expiry from a grant, `subscriptionTrial` while that period is a free trial, `graceUntil`, the end of Apple's billing grace period after that period, which keeps the plan running though its period has ended, and `lifetime` while an App Store lifetime purchase stands. A refund or an expiry takes the subscription off it, unless a later period is already on it, a new period clears the grace period, and a lifetime refund takes lifetime off it. The sync route and TRANSFER set them from RevenueCat, and mark the record `hadPlan` once RevenueCat lists any Gold product for the account, running, expired or refunded, so the web's free week isn't a second one. A subscription an ending falls back to is written `trialing` with `trial_end` while its period is a trial.
- EXPIRATION leaves a lifetime profile alone and otherwise ends the App Store plan. A retried expiry for a purchase older than the newest subscription purchase on record, after a renewal or a new purchase, ends nothing. Purchase times decide, not dates, since an expiry for the current purchase can carry an earlier date than the one stored, when a family share is revoked partway through the period or a cancellation for a failed renewal stored its grace period's end, and it still ends the plan and takes the period off the record. Only when a purchase time is missing does the stored `subscription_expires_at` decide.
- When an App Store plan ends, by expiry or refund, the account may still hold another plan, and the profile gets it, with its status, before it gets free with the status and `trial_end` cleared: lifetime from the web or the App Store first, then an App Store subscription whose period is still ahead on the record, written with its expiry so stripe.js sees it, then a web subscription. So a yearly subscriber who refunds a lifetime purchase keeps Gold until the yearly ends. Web plans come from the check stripe.js hands in with `setWebPlanCheck` (a web subscription or lifetime, with its status and trial end). A profile with no `stripe_customer_id` is checked with a null customer, so the account's customers are searched by `metadata.supabase_user_id`, and a Stripe or record read that fails answers 500 so RevenueCat sends the event again. With no check handed in, an event that ends an App Store plan counts only the App Store record, and the sync route and TRANSFER don't run, since a plan bought on the web would look like none and be written over: the sync answers 503 and TRANSFER is only logged. stripe.js hands the check in when Stripe is configured, which PR #19 wires.
- BILLING_ISSUE changes nothing during Apple's grace period. The profile keeps the period's own end through it, from the sync too, so the EXPIRATION sent when the grace period runs out matches it and isn't taken for a retry of an older period. TRANSFER, purchases a restore moved between accounts, reads every account id on both sides from RevenueCat's REST API and writes the plan RevenueCat now holds, so the account the purchases left loses them and the one they reached gets them. Without `REVENUECAT_SECRET_KEY` or the web plan check it's logged to settle by hand. The key is never logged.
- `syncStorePlan`, for checkout, reads RevenueCat and writes the record and profile as the sync route does, in the account's turn, which counts a billing grace period and a renewal the webhook never got. Checkout calls it for Gold whose App Store expiry has passed, since an EXPIRATION that's late or lost would leave the profile Gold and keep the account out of web checkout for good, and for an App Store plan RevenueCat shows that the profile never got. The record alone can't tell a grace period from a plan that ended, and a web plan sold during one would be billed twice once Apple's retry goes through, so without `REVENUECAT_SECRET_KEY` or the web plan check it syncs nothing and answers null. A read or write that fails throws.
- `revenueCatHoldings` answers what RevenueCat says the App Store holds for the account, read as the sync reads it: whether Lifetime stands, a running subscription's period and grace period, and whether RevenueCat lists any Gold plan at all, running, expired or refunded, so someone whose App Store trial or plan came before the record began, or lapsed, doesn't get the web's free week too. It's null without `REVENUECAT_SECRET_KEY`, and a read that fails or runs past its `timeoutMs` throws.
- An event whose `app_user_id` isn't an account id, such as a guest's `$RCAnonymousID`, goes to the one account id among its `original_app_user_id` and `aliases`. With none, or more than one, it's skipped with 200. A purchase or grant for an account with no profile row makes a bare row first, as checkout does. Other events for such an account and unknown products are skipped with 200. A failed read or write of the profile or the purchase record answers 500 so RevenueCat retries.
- Sandbox subscriptions are applied, because App Review buys in the sandbox and they run out on their own. A sandbox lifetime purchase, or its refund, applies only for accounts listed in `REVENUECAT_SANDBOX_LIFETIME_USERS`, so a TestFlight tester's free purchase can't make a production profile lifetime. The skip is logged. The sync route reads sandbox purchases the same way.

### src/routes/stack-signal.js
- **Purpose:** Stack Signal curated news articles
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-03-16

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/stack-signal | Public | List articles; params: limit, offset, category |
| GET | /v1/stack-signal/latest | Public | Latest synthesis article |
| GET | /v1/stack-signal/:slug | Public | Article by slug |

### src/routes/social.js
- **Purpose:** Social engagement — views, likes, comments on Stack Signal articles
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-04-07

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/stack-signal/articles/:id/view | Public | Record view (deduped by user/device) |
| POST | /v1/stack-signal/articles/:id/like | Public (UUID) | Toggle like |
| GET | /v1/stack-signal/articles/:id/likes | Public | Get like count + user_liked flag |
| POST | /v1/stack-signal/articles/:id/comments | Public (UUID) | Post comment (max 1000 chars) |
| GET | /v1/stack-signal/articles/:id/comments | Public | List comments (paginated) |
| DELETE | /v1/stack-signal/articles/:id/comments/:commentId | Public (UUID, owner only) | Delete own comment |

### src/routes/dealerPrices.js
- **Purpose:** Comparative dealer pricing with affiliate links
- **Exports:** Express router
- **Dependencies:** supabase, dealerScraper
- **Last modified:** 2026-03-06

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/dealer-prices | Public | Compare dealer prices; params: metal, weight |
| GET | /v1/dealer-prices/products | Public | List tracked products |
| POST | /v1/dealer-prices/click | Public | Log affiliate click |

### src/routes/api-keys.js
- **Purpose:** User-facing API key management (generate, list, revoke)
- **Exports:** Express router
- **Dependencies:** supabase, crypto, middleware/api-key-auth (hashKey)
- **Last modified:** 2026-04-11
- **Auth:** Supabase session JWT via `Authorization: Bearer <jwt>` — validated inline via `supabase.auth.getUser(jwt)`. Not authenticated via the API keys it manages (chicken-and-egg avoidance)
- **Limits:** Max 3 keys per user; default tier `free`, default rate_limit 100/hr

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/api-keys/generate | Supabase JWT | Generate new key `ts_live_<48 hex>` — returns raw key ONCE, then only the hash is stored |
| GET | /v1/api-keys | Supabase JWT | List user's keys with `key_preview` (last 8 chars of hash), tier, rate_limit, last_used_at, request_count |
| DELETE | /v1/api-keys/:id | Supabase JWT | Revoke key — 404 if not owned by caller |

### src/routes/account.js
- **Purpose:** What Google Play's review asks for. A report on one of Troy's replies, kept for a person to review, and deleting the signed-in account with everything kept for it
- **Exports:** `createAccountRouter({ supabase })`, `createTroyReportHandler({ supabase })`, `USER_TABLES`
- **Dependencies:** supabase (service role)
- **Auth:** reports need none, so a visitor can file one. Deletion takes the Supabase session JWT as `Authorization: Bearer <jwt>` and acts only for that account, never an id in the body
- **Deletion order:** troy_messages through the account's conversations, then every table in `USER_TABLES`, the app_state keys carrying the id, the account's id taken off its troy_reports, profiles, and the sign-in last through `auth.admin.deleteUser`. A step that fails stops it before the sign-in goes, so asking again finishes it. A table the database doesn't have is passed over
- **Stripe:** an account whose Stripe plan will charge again gets 409 `stripe_plan_active` and is told to cancel first, since deleting the account wouldn't stop Stripe billing the card. The route asks Stripe, since the profile's `subscription_status` stays `active` after the cancellation webhook. A subscription active, trialing, past due or unpaid and not set to cancel at period end counts, Lifetime accounts included, since a plan bought before Lifetime keeps charging. When Stripe can't be asked, it answers 503 and deletes nothing. Without `STRIPE_SECRET_KEY` it goes by the profile's tier and status. App Store and Play plans are the stores' to cancel
- **Story counts:** the stories the account liked or commented on are counted again after its rows go, even when a later table fails, so `like_count` and `comment_count` on stack_signal_articles stay right and a retry doesn't need to find them again

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/troy/report | None | `{ userId?, conversationId?, messageId?, reason, content }`, content kept to 4,000 characters. 201 `{ id }`, 400 on a missing reason or content or an id that isn't one, 500 with the support address when it can't be saved |
| DELETE | /v1/account | Supabase JWT | Deletes the account. 200 `{ deleted: true }`, 401 without a session, 409 on a Stripe plan that will charge again, 503 when Stripe can't be asked, 500 when a step fails |

### src/routes/mcp.js
- **Purpose:** Model Context Protocol (MCP) server — wraps 6 public tools for AI agent consumption via the Streamable HTTP transport
- **Exports:** `handleMcp`, `createMcpServer`
- **Dependencies:** `@modelcontextprotocol/sdk` (McpServer + StreamableHTTPServerTransport), zod, crypto (randomUUID), supabase, price-fetcher
- **Last modified:** 2026-04-11

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /mcp | Public | JSON-RPC request (client→server); may upgrade to SSE stream |
| GET | /mcp | Public | Opens SSE stream for server→client notifications |
| DELETE | /mcp | Public | Terminates the client's session |

All three methods route to the single `handleMcp` function which calls `transport.handleRequest(req, res[, req.body])`.

**Public tools (no auth):**
- `get_spot_prices` — calls `getSpotPrices()` directly
- `get_price_history` — params: `metal`, `range` (1M|3M|6M|1Y|5Y|ALL); queries `price_log` table
- `get_stack_signal` — params: `limit`, `offset`, `category`; queries `stack_signal_articles`
- `get_vault_watch` — optional `metal` param; queries `vault_data` (latest per metal)
- `get_junk_silver` — params: `dimes`, `quarters`, `half_dollars`, `kennedy_40`, `dollars`, `war_nickels`
- `get_speculation` — params: `gold`, `silver`, `platinum`, `palladium` (target prices); returns multipliers and change_pct per metal

**Authenticated tools (api_key param, validated via SHA-256 → api_keys table):**
- `chat_with_troy` — params: `message`, `api_key?`; with key: enriches Troy prompt with user's holdings + spot prices; without key: market-only context. Uses Gemini Flash.
- `get_portfolio` — params: `api_key` (required); queries holdings, calculates per-metal breakdown (oz, value, cost), total value/cost/gain. Returns 401 error object if key invalid.
- `add_holding` — params: `api_key`, `metal`, `type?`, `quantity`, `weight_oz`, `purchase_price`, `purchase_date?`; inserts into holdings table, returns created record
- `get_analytics` — params: `api_key`; per-metal cost basis, avg cost/oz, break-even, unrealized P/L, purchase count, first/latest purchase dates
- `scan_receipt` — params: `api_key`, `image_base64`; sends to Gemini 2.5 Flash vision, extracts dealer/items/prices/metals. Same prompt as REST scan-receipt.js
- `get_daily_brief` — params: `api_key?`; with key: personalized brief from `daily_briefs` table; without key: latest Stack Signal synthesis editorial

**Auth helper:** `validateApiKey(apiKey)` hashes with SHA-256 via `hashKey()` from `middleware/api-key-auth.js`, looks up in `api_keys` table, bumps `last_used_at` + `request_count` (fire-and-forget). Returns `{ userId, keyRow }` or `{ error }`.

**Shared helper:** `fetchHoldings(userId)` queries `holdings` table filtered by `user_id` + `deleted_at IS NULL`, ordered by `created_at DESC`.

**Session management:** Per-session model — each new client gets its own `McpServer` + `StreamableHTTPServerTransport` pair. Sessions stored in an in-memory `Map<sessionId, { server, transport, lastActivity }>`. POST without `Mcp-Session-Id` header creates a new session. POST/GET/DELETE with the header routes to the existing session. Stale sessions cleaned up after 30 minutes of inactivity (checked every 5 minutes). DELETE explicitly removes the session.

**Body parsing:** `/mcp` routes are mounted in `index.js` BEFORE the global `express.json()` middleware (alongside the Stripe webhook) so malformed or empty POST bodies don't get rejected by the global JSON parser. The `handleMcp` function uses its own `readRawBody()` helper that reads the raw stream, attempts `JSON.parse`, and falls back to `{}` on failure — the MCP transport then handles the error path with a proper JSON-RPC error response.

**Breaking change from prior SSE transport:** the old `/mcp/sse` + `/mcp/messages?sessionId=...` endpoints and the per-session transport map are gone. Clients must upgrade to speak Streamable HTTP at `/mcp`. The prior `GET /mcp` → `/.well-known/mcp.json` redirect in `llms.js` was removed because it conflicted with the new transport's GET handler. Discovery still works via `/.well-known/mcp.json` and `/.well-known/mcp/server-card.json`.

### src/routes/junk-silver.js
- **Purpose:** Junk silver melt value calculator for pre-1965 US coinage
- **Exports:** Express router
- **Dependencies:** price-fetcher (getSpotPrices)
- **Last modified:** 2026-04-11

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/junk-silver | Public | Calculate melt value; query params: dimes, quarters, half_dollars, kennedy_40, dollars, war_nickels (all optional integers) |

Silver content per coin (troy oz): dimes 0.07234, quarters 0.18084, half_dollars 0.36169, kennedy_40 0.14792 (40% silver), dollars 0.77344, war_nickels 0.05626. Returns total silver oz, total melt value, and per-$1-face breakdown per coin type.

### src/routes/snapshots.js
- **Purpose:** Daily portfolio snapshots for historical charts
- **Exports:** Express router
- **Dependencies:** supabase
- **Last modified:** 2026-04-07

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /v1/snapshots | Public (UUID) | Save daily snapshot (upserts by user+date) |
| GET | /v1/snapshots/:userId | Public (UUID) | Get snapshots; params: range (1W–ALL) |

### src/routes/widget.js
- **Purpose:** iOS widget data with sparkline charts
- **Exports:** Express router
- **Dependencies:** supabase, price-fetcher
- **Last modified:** 2026-03-01

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/widget-data | Public | Sparkline data for iOS widget |

### src/routes/min-version.js
- **Purpose:** Force-update version gating
- **Exports:** Express router
- **Dependencies:** None
- **Last modified:** 2026-02-24

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/min-version | Public (no rate limit) | Minimum app version check |

### src/routes/legal.js
- **Purpose:** Privacy policy and terms of use pages (TroyStack branded, support@troystack.com)
- **Exports:** Express router
- **Dependencies:** None
- **Last modified:** 2026-04-11

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /privacy | Public | 301 redirect to troystack.com/privacy |
| GET | /terms | Public | 301 redirect to troystack.com/terms |

### src/routes/llms.js
- **Purpose:** LLM discoverability endpoints (contact: support@troystack.com)
- **Exports:** Express router
- **Dependencies:** None
- **Last modified:** 2026-04-11

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /robots.txt | Public (open CORS) | Allow list for AI crawlers (ChatGPT-User, Claude-Web, PerplexityBot) + Sitemap directive |
| GET | /sitemap.xml | Public (open CORS) | XML sitemap of all public endpoints for crawler discovery |
| GET | /llms.txt | Public (open CORS) | LLM-readable app description |
| GET | /openapi.json | Public (open CORS) | OpenAPI 3.0 spec — covers prices, price history, stack-signal, stack-signal/latest, market-intel, vault-watch, junk-silver, speculation, portfolio, holdings, analytics |
| GET | /.well-known/ai-plugin.json | Public (open CORS) | AI plugin manifest (TroyStack branding, troystack.com logo/legal, support@troystack.com) |
| GET | /.well-known/mcp.json | Public (open CORS) | MCP server manifest — 6 public tools: get_spot_prices, get_price_history, get_stack_signal, get_vault_watch, get_junk_silver, get_speculation |
| GET | /.well-known/mcp/server-card.json | Public (open CORS) | MCP server card for registries — points at `/mcp/sse` transport URL with tool summaries, contact, website, logo |
| GET | /.well-known/oauth-protected-resource | Public (open CORS) | OAuth protected resource metadata — empty `authorization_servers` array signals "no auth required" per MCP OAuth spec |
| GET | /.well-known/oauth-protected-resource/mcp | Public (open CORS) | Same payload as above; MCP clients probing the resource-scoped path |

Root response `GET /` now includes top-level `mcp`, `openapi`, `llms`, `sitemap`, `docs` URLs for crawler discovery alongside the existing endpoint catalog.

### src/routes/admin-health.js
- **Purpose:** Single canonical admin health endpoint — structured status across every TroyStack subsystem. Feeds the admin dashboard, alerting cron, and the future `@mts/admin-health` package for the AI factory.
- **Exports:** Express router
- **Dependencies:** `src/admin/health/*` (orchestrator + per-category check modules)
- **Last modified:** 2026-04-18

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /v1/admin/health | Public | Overall status + summary counts (green/yellow/red/unknown). No `checks` array. |
| GET | /v1/admin/health?verbose=true | `X-Admin-Auth-Key` | Same summary endpoint; when `verbose=true` (or `1`) is set AND the admin header matches, returns the full `checks` array. Unauthenticated verbose requests fail-closed 401. |
| GET | /v1/admin/health/detailed | `X-Admin-Auth-Key` | Same envelope plus full `checks` array with per-check status, details, metric, duration. |
| GET | /v1/admin/health/:checkId | `X-Admin-Auth-Key` | Runs a single check by id and returns its result object. |
| POST | /v1/admin/finance/run-now | `X-Admin-Auth-Key` | Manually triggers `runAllCostSources()`; returns full orchestrator response (summary + per-source results). Upserts rows into `cost_snapshots` on today's ET date. |
| GET | /v1/admin/finance/costs/latest | `X-Admin-Auth-Key` | Returns the most recent `snapshot_date`'s rows ordered by `amount_usd` desc, plus `total_usd`, `source_count`. 404 if no snapshots exist. |
| GET | /v1/admin/engagement | `X-Admin-Auth-Key` | Stack engagement analytics: active users, Troy messages, voice plays, Signal reads (today + 7d sparkline), 30d feature-usage matrix, voice-vs-text ratio, top 10 power users. 60s in-memory cache; gapped metrics return `available:false` + `gap_reason` instead of throwing. Lives in `src/routes/admin-engagement.js`. |

Auth model: shared secret via `ADMIN_AUTH_KEY` env var (compared verbatim against `X-Admin-Auth-Key` header). If the env var is unset, protected endpoints fail-closed with 401 and a boot-time warning is logged. See §9 for the full system overview.

---

## 2. Middleware

### src/middleware/auth.js
- **Purpose:** Strict API key authentication — Bearer token → SHA-256 hash → api_keys table lookup. Returns 401 if no key present.
- **Exports:** `authenticateApiKey(req, res, next)`, `hashApiKey(key)`
- **Dependencies:** supabase, crypto
- **Last modified:** 2026-02-18
- **Attaches to req:** `userId`, `apiKeyId`, `tier`, `rateLimit`
- **Used by:** /v1/portfolio, /v1/analytics, /v1/holdings

### src/middleware/api-key-auth.js
- **Purpose:** Permissive global API key middleware — validates if a key is present, passes through if not
- **Exports:** `apiKeyAuth(req, res, next)`, `hashKey(key)`
- **Dependencies:** supabase, crypto
- **Last modified:** 2026-04-11
- **Extracts key from:** `x-api-key` header (preferred), or `Authorization: Bearer ts_live_...` (only tokens starting with `ts_live_` are treated as API keys, so Supabase JWTs pass through)
- **Rate limit:** Hourly via `app_state` key `api_key_hourly_${keyId}_${YYYY-MM-DDTHH}` — auto-resets each hour. Returns 429 with `{error, limit, reset}` when exceeded
- **Side effects:** Fire-and-forget increment of hourly bucket + update `api_keys.last_used_at` + `api_keys.request_count`
- **Attaches to req:** `req.apiKey = { id, user_id, tier, rate_limit }` on success
- **Applied:** Globally via `app.use(apiKeyAuth)` in index.js (after body parsing, before routes)
- **Coexists with auth.js:** Both can run on the same request — this one silently validates globally, `authenticateApiKey` still enforces strict auth on portfolio/analytics/holdings routes

### src/middleware/rateLimit.js
- **Purpose:** Three-tier rate limiting
- **Exports:** `publicLimiter` (100/min per IP), `authenticatedLimiter` (30/min per user), `developerLimiter` (tier-based hourly: free=100, pro=1000, enterprise=10000)
- **Dependencies:** express-rate-limit, supabase
- **Last modified:** 2026-02-18

### CORS (in index.js)
- Allowed origins: `troystack.com` (root, www, app), `troystack.ai` (root, www, which redirect to troystack.com), `stacktrackergold.com` (root, www, app — legacy), `localhost:5173`, `localhost:3000`
- Vercel previews of troystack-webapp (`https://troystack-webapp-*-jon-5842s-projects.vercel.app`) so a pull request's preview can read the API
- LLM discovery endpoints use open CORS
- Mobile apps, curl, server-to-server allowed (no origin)

### Body parsing (in index.js)
- `express.json({ limit: '20mb' })` for all routes
- Stripe webhook uses `express.raw()` before JSON parser for signature verification

---

## 3. Cron Jobs

All scheduled in `src/index.js`. Timezone: UTC unless noted. 21 run. The intelligence and daily brief crons run only when `GEMINI_API_KEY` is set, and the Stripe reconcile only when `STRIPE_SECRET_KEY` is set. Struck rows are commented out in index.js.

| Schedule | Time (EST) | Job | Source |
|----------|-----------|-----|--------|
| `30 11 * * *` | 6:30 AM | Intelligence generation, once a day across restarts with one retry | intelligence-catchup.js `runCronOncePerDay()` |
| `35 11 * * *` | 6:35 AM | Daily brief for Gold/Lifetime users + push | intelligence.js `generateDailyBrief()` |
| `0 23 * * *` | 6:00 PM | COMEX vault data scrape | comex-scraper.js `scrapeComexVaultData()` |
| `* * * * *` | Every 60s | Price fetch + cache update + price_log write (Yahoo Finance primary) | price-fetcher.js `fetchLiveSpotPrices()`, price_log written every 60s (decimated later). One live fetch runs at a time: the cron, startup and `getSpotPrices()` callers that arrive while one is running share it, and one still running after 30 seconds is replaced. At that point everyone waiting on it, however late they joined, gets the cached prices rather than waiting on a fetch that may never finish. A replaced fetch that finishes later writes nothing, so it can't put back older prices |
| `*/5 * * * *` | Every 5 min | Price alert checker | price-alert-checker.js `checkPriceAlerts()` |
| `*/15 * * * *` | Every 15 min | Stack Signal article pipeline (~41 feeds, signal scoring, max 5 scored per run, one article per open slot, 8 slots a day every 3 hours from 00:00 UTC) | stack-signal-processor.js `runStackSignalPipeline()` |
| `15 11 * * *` | 6:15 AM | Stack Signal daily synthesis → podcast episode hook (TTS flagship → troy-podcast bucket → podcast_episodes) → catch-up sweep healing the last 3 days' missed/failed episodes; each in its own try/catch, never breaks the article publish | stack-signal-processor.js `generateStackSignal()` + podcast.js `generateEpisode()` / `sweepRecentEpisodes()` |
| `30 21 * * 1-5` | 4:30 PM (weekdays) | Stack Signal evening digest | `generateStackSignal('evening')` |
| `0 22 * * 5` | 5:00 PM (Fri) | Weekly recap | `generateStackSignal('weekly_recap')` |
| `15 11 * * 1` | 6:15 AM (Mon) | Weekly preview | `generateStackSignal('weekly_preview')` |
| ~~`0 22 * * 0`~~ | ~~6:00 PM (Sun)~~ | **DISABLED** 2026-05-30, X integration off. Weekly X thread to @troystack_ | weekly-thread.js `generateAndPostWeeklyThread()` |
| ~~`*/5 * * * *`~~ | ~~Every 5 minutes~~ | **DISABLED** 2026-05-30, X integration off. Tweet queue processor (1 tweet per cycle, urgent first) | auto-tweet.js `processTweetQueue()` |
| `0 */4 * * *` | Every 4 hours | YouTube intelligence scrape | intelligence-scraper.js `scrapeYouTubeChannels()` |
| ~~`0 */2 * * *`~~ | ~~Every 2 hours~~ | **DISABLED** 2026-05-30, X integration off. Twitter intelligence scrape | intelligence-scraper.js `scrapeTwitterAccounts()` |
| `0 */3 * * *` | Every 3 hours | Reddit intelligence scrape | intelligence-scraper.js `scrapeReddit()` |
| `*/5 * * * *` | Every 5m (market) / 15m (off) | Composite spot price cross-check | price-consensus.js `updateCompositePrice()` |
| `0 3 * * *` (ET) | 3:00 AM EST nightly | price_log decimation (5-min / 1-hour / daily tiers, skips rows already marked) | price-log-decimator.js `decimatePriceLog()` |
| `0 22 28-31 * *` | 5:00 PM (last day) | Monthly recap | `generateStackSignal('monthly_recap')` |
| `0 15 1 1 *` | 10:00 AM (Jan 1) | Yearly recap | `generateStackSignal('yearly_recap')` |
| `10 8 * * *` | 3:10 AM | TTS audio cache TTL cleanup (evicts troy-voice-cache objects >30 days old) | tts-cache.js `cleanupExpired()` |
| `7-59/10 * * * *` | Every 10 min from :07 | Signal hero images, light JPEG copies of the PNGs, 20 a run until each has one | signal-image-web.js `runSignalImageWeb()` |
| `40 9 * * *` | 4:40 AM | Stripe reconcile, the profile follows Stripe for every Gold profile with a customer | stripe.js `reconcileWebGold()` |
| `0 2 * * *` (ET) | 2:00 AM EST nightly | Finance cost snapshot into `cost_snapshots` | admin/finance `runAllCostSources()` |
| `15 12 * * *` | 7:15 AM | Podcast heal cron — sweeps the last 3 days for missing/expired-pending episodes; an hour past generation (outside the 10-min claim lease) and independent of the 11:15 process surviving | podcast.js `sweepRecentEpisodes(3)` |
| ~~`5 * * * *`~~ | ~~Every hour at :05~~ | **DISABLED** — Dealer price scraping (re-enable when affiliate integrations ready) | dealerScraper.js `scrapeAllDealers()` |

---

## 4. Database Schema (Supabase PostgreSQL)

### profiles
- `id` (UUID, PK) — Supabase auth user ID
- `subscription_tier` (text) — free, gold, lifetime
- `stripe_customer_id` (text)
- Also `display_name`, `revenucat_user_id`, `subscription_status`, `subscription_expires_at`, `trial_end`, `created_at`, `updated_at`. There is no email column; email lives in `auth.users`.
- Used by: stripe.js, intelligence.js, troy-chat.js, stack-signal-push.js
- RLS has one policy, "Users can view own profile", FOR ALL to public USING (auth.uid() = id). A signed-in user can read and write their own row with the public key.
- Plan guard, `migrations/006_profiles_billing_guard.sql`. A BEFORE INSERT OR UPDATE trigger, `profiles_keep_plan`, keeps `subscription_tier`, `subscription_status`, `subscription_expires_at`, `trial_end` and `stripe_customer_id` as they were on any write from an `anon` or `authenticated` session, and sets them to free and empty on such an insert. The service role, which the API and the RevenueCat and Stripe webhooks use, and the SQL editor are unaffected. The iPhone app's own plan sync writes with the user's session, so once the guard is on those writes leave the plan alone and App Store plans arrive only through the RevenueCat webhook. That webhook has to handle lifetime purchases and retry on failure before the guard goes on, which revenuecat-webhook.js does. The guard also runs only once POST /v1/revenuecat/sync is live with `REVENUECAT_SECRET_KEY` set and the app version that calls it after `Purchases.logIn` and after a restore is the one people have, since until then the app's own profile write is the only way a guest's purchase, or one a restore moved, reaches profiles. Rollback is `drop trigger profiles_keep_plan on public.profiles;`. It runs in the Supabase SQL editor on Jon's sentence.

### holdings
- `id` (UUID, PK), `user_id` (UUID, FK→profiles)
- `metal` (text), `type` (text, product name), `quantity` (int), `weight_oz` (numeric), `weight_unit` (text), `total_oz` (numeric)
- `purchase_price` (numeric), `purchase_date` (date), `notes` (JSONB — spot_price, premium, source)
- `deleted_at` (timestamp, soft delete)
- Used by: portfolio.js, analytics.js, holdings.js, intelligence.js, troy-chat.js

### price_log
- `id` (serial PK), `timestamp` (timestamptz)
- `gold_price`, `silver_price`, `platinum_price`, `palladium_price` (numeric — spot prices)
- `source` (text)
- `decimated_to` (text, nullable) — decimation tier: `5min` | `1hour` | `daily`. NULL means still at raw 60s resolution (last 24h). Set by `price-log-decimator.js`.
- Used by: prices.js, analytics.js, portfolio.js, widget.js, speculation.js, price-log-decimator.js

### push_tokens
- `id` (UUID, PK), `user_id` (UUID, nullable), `device_id` (text, nullable)
- `expo_push_token` (text, unique), `platform` (text), `app_version` (text)
- `last_active` (timestamptz)
- Used by: push.js, index.js (daily brief push), comex-scraper.js, price-alert-checker.js, stack-signal-push.js

### notification_preferences
- `user_id` (UUID, PK)
- `daily_brief`, `morning_brief`, `market_alerts`, `critical_alerts`, `price_alerts`, `breaking_news`, `comex_alerts` (boolean)
- `comex_gold`, `comex_silver`, `comex_platinum`, `comex_palladium` (boolean)
- Used by: push.js, index.js, comex-scraper.js, price-alert-checker.js, stack-signal-push.js

### price_alerts
- `id` (UUID, PK), `user_id` (UUID, nullable), `device_id` (text, nullable)
- `metal` (text), `target_price` (numeric), `direction` (text: above/below)
- `enabled` (boolean), `triggered` (boolean)
- Used by: push.js, price-alert-checker.js

### intelligence_briefs
- `id` (UUID, PK), `date` (date)
- `title`, `summary`, `category`, `source`, `source_url` (text)
- `relevance_score` (numeric)
- Used by: intelligence.js, market-intel.js, daily brief generation

### daily_briefs
- `id` (UUID, PK), `user_id` (UUID, FK→profiles), `date` (date)
- `brief_text` (text), `generated_at` (timestamptz)
- Unique on (user_id, date)
- Used by: intelligence.js

### troy_conversations
- `id` (UUID, PK), `user_id` (UUID)
- `title` (text), `created_at`, `updated_at` (timestamptz)
- Used by: troy-chat.js

### troy_messages
- `id` (UUID, PK), `conversation_id` (UUID, FK→troy_conversations)
- `role` (text: user/assistant), `content` (text)
- `created_at` (timestamptz)
- Used by: troy-chat.js

### troy_question_usage
- `user_id` (UUID, PK), `questions_used` (int), `period_start` (timestamptz)
- Rolling 1-day window: free=3/day, gold=30/day
- Used by: troy-chat.js

### troy_reports
- `id` (UUID, PK), `user_id`, `conversation_id`, `message_id` (UUID, nullable, not foreign keys so a report outlives its chat)
- `reason` (text), `content` (text, up to 4,000 characters), `reviewed_at`, `created_at` (timestamptz)
- Row-level security on with no policies, so only the service role reaches it (migration 008)
- Used by: account.js

### podcast_episodes
- `slug` (text, PK — matches stack_signal_articles.slug, e.g. `the-stack-signal-2026-07-31`)
- `audio_url` (text — public troy-podcast bucket URL, RSS enclosure), `audio_bytes` (bigint), `duration_sec` (int — bytes/16000 @128kbps CBR)
- `status` (text: `pending` | `complete`, default `complete`), `attempt_started_at` (timestamptz — lease start of the owning attempt), `attempt_token` (uuid — identity of the owning attempt; every acquisition writes a fresh one)
- `title` (text — the day's news plus a short date, `Gold Holds $4,057, Silver $53.77 as Fed Decision Looms | Oct 28`, from podcast-title.js; episodes before 014 keep a dated title), `description` (text), `published_at`, `created_at` (timestamptz)
- Migrations: `migrations/004_podcast_episodes.sql` (applied to production 2026-07-31) + `migrations/005_podcast_episode_status.sql` (**must be applied before podcast v1 deploys**). `scripts/setup-podcast-tables.js` prints both (display-only). `migrations/014_podcast_episode_titles.sql` retitles Oct 15 to 28, 2026 and drops the em dash from older dated titles; needs no deploy, rollback in its header
- Used by: podcast.js (service + route)

**Episode lifecycle state machine** (podcast.js): `pending` = an attempt owns the row, lease = `attempt_started_at` + 10 min (`CLAIM_LEASE_MINUTES`), identity = `attempt_token`; `complete` = finalized, served by the feed. Every ownership change is one atomic statement writing a fresh token — PK INSERT (`NEW` → pending), CAS stale-claim UPDATE (`pending` + expired lease → pending, lease + token refreshed; exactly one concurrent winner), CAS force-demote (`complete` → pending, fresh lease + token, bytes zeroed — overlapping plain calls see an active attempt), token-bound finalize (`pending` + my token → complete + real bytes; a superseded owner matches 0 rows and exits). An advisory pre-upload re-read aborts a superseded attempt before it touches storage; accepted residual: ms-scale TOCTOU between that check and the upload means a superseded upload can land after someone else's finalize — self-corrected by the next `--force`. A crash at any point leaves `pending`, claimable after the lease expires — healed automatically by the next cron fire, the 12:15 heal cron, or a manual run.

### stack_signal_articles
- `id` (UUID, PK), `slug` (text, unique)
- `title`, `troy_one_liner`, `troy_commentary` (text)
- `sources` (JSONB — array of {title, url, source})
- `category`, `image_url` (text), `relevance_score` (numeric), `is_stack_signal` (boolean)
- `published_at` (timestamptz), `gold_price_at_publish`, `silver_price_at_publish` (numeric)
- `tweet_text` (text, nullable) — pre-generated Troy tweet for auto-posting, generated during article creation via `generateTweetText()`
- `signal_score` (int, default 50) — RSS signal score (0-100) from `scoreArticle()`
- `urgent` (boolean, default false) — true if `signal_score >= 90` (breaking-news threshold)
- Scoring paths:
  - **Cluster synthesis** (`runStackSignalPipeline` in stack-signal-processor.js) — carries forward the MAX `signal_score` of the cluster's source articles; `urgent` is derived at save time as `signal_score >= 90`
  - **Editorial synthesis** (`generateStackSignal`, `generateClaudeDailySynthesis`) — hard-code `signal_score = 95`, `urgent = true`. These are curated daily/weekly digests, not algorithmically scored
- `view_count`, `like_count`, `comment_count` (int)
- Used by: stack-signal.js, social.js, stack-signal-processor.js, intelligence.js, auto-tweet.js

### article_views
- `id` (UUID, PK), `article_id` (UUID, FK), `user_id` (UUID, nullable), `device_id` (text, nullable)
- Used by: social.js

### article_likes
- `id` (UUID, PK), `article_id` (UUID, FK), `user_id` (UUID)
- Used by: social.js

### article_comments
- `id` (UUID, PK), `article_id` (UUID, FK), `user_id` (UUID)
- `content` (text), `created_at` (timestamptz)
- Used by: social.js

### vault_data
- `id` (serial PK), `metal` (text), `date` (date)
- `registered_oz`, `eligible_oz`, `combined_oz` (numeric)
- `registered_change_oz`, `eligible_change_oz`, `combined_change_oz` (numeric)
- `open_interest_oz`, `oversubscribed_ratio` (numeric)
- Unique on (metal, date)
- Used by: vault-watch.js, comex-scraper.js

### portfolio_snapshots
- `user_id` (UUID), `snapshot_date` (date)
- `total_value`, `gold_value`, `silver_value`, `platinum_value`, `palladium_value` (numeric)
- `gold_oz`, `silver_oz`, `platinum_oz`, `palladium_oz` (numeric)
- `gold_spot`, `silver_spot`, `platinum_spot`, `palladium_spot` (numeric)
- Unique on (user_id, snapshot_date)
- Used by: snapshots.js

### scan_usage
- `user_id` (text — can be UUID or $RCAnonymousID), `scans_used` (int), `period_start` (timestamptz)
- 5 scans per 30-day rolling period
- Used by: scan-usage.js

### dealer_prices
- `id` (serial PK), `dealer` (text), `product_name` (text)
- `metal` (text), `weight_oz` (numeric), `price` (numeric), `spot_premium` (numeric)
- `affiliate_url` (text), `scraped_at` (timestamptz)
- Used by: dealerPrices.js, dealerScraper.js

### affiliate_clicks
- `id` (serial PK), `dealer` (text), `product_name` (text), `metal` (text)
- `weight_oz` (numeric), `user_id` (UUID, nullable), `clicked_at` (timestamptz)
- Used by: dealerPrices.js

### breaking_news
- `id` (UUID, PK), `title`, `body` (text), `metal` (text, nullable), `severity` (text)
- Used by: push.js, market-intel.js

### notification_log
- `id` (serial PK), `user_id` (UUID), `type` (text), `metal` (text)
- `target_price`, `current_price` (numeric), `sent_at` (timestamptz)
- Used by: price-alert-checker.js

### troy_intelligence
- `id` (UUID, PK), `source_type` (text: youtube/twitter/reddit/rss/comex/central_bank)
- `source_name` (text — channel/handle/subreddit), `source_url` (text, dedup key)
- `raw_content` (text — transcript/post/tweet), `extracted_claims` (JSONB — array of strings)
- `key_figures` (JSONB — `[{label, value}]`), `sentiment` (text: bullish/bearish/neutral)
- `relevance_score` (int, 0-100), `topics` (text[]), `processed` (boolean)
- `created_at` (timestamptz)
- Indexes: `source_type`, `created_at DESC`, `relevance_score DESC`
- Used by: intelligence-scraper.js, troy-chat.js (prompt injection), stack-signal-processor.js (article context), intelligence.js (daily brief prompt)

### tweet_queue
- `id` (UUID, PK), `article_id` (UUID, FK → stack_signal_articles, ON DELETE CASCADE)
- `tweet_text` (text), `article_url` (text), `signal_score` (int), `urgent` (boolean)
- `scheduled_for` (timestamptz — when to post), `posted` (boolean, default false)
- `posted_at` (timestamptz), `tweet_id` (text — Twitter response ID)
- `error_message` (text — last X API failure, truncated to 500 chars; cleared on successful post)
- `last_attempt_at` (timestamptz — set before each X call, so a crash still leaves evidence)
- `attempt_count` (int, default 0 — incremented per cron tick; rows exceeding `MAX_ATTEMPTS=5` in auto-tweet.js are skipped forever so one bad row can't block the queue)
- `created_at` (timestamptz)
- Indexes: `(posted, scheduled_for) WHERE posted = false`, `(urgent, posted) WHERE urgent = true AND posted = false`
- Used by: auto-tweet.js (enqueueTweet + processTweetQueue), stack-signal-processor.js (pipeline enqueues after save)

### app_state
- `key` (text, PK), `value` (text/JSONB)
- Access, `migrations/007_app_state_private.sql`. Only the API reads or writes app_state, with the service role. The live table had a "Public read app state" policy that let anyone holding the apps' public key read every row, which with #19 and #21 includes each account's `revenuecat_grant` record and the turn rows, so 007 drops it, takes the table's privileges off anon and authenticated, and leaves the two voice cap functions callable only by the service role. It runs in the Supabase SQL editor before #19 and #21 go live, and it's re-run safe.
- General-purpose key-value store for: cron locks, daily caps, voice usage counters, DALL-E usage, push dedup
- Key patterns: `daily_brief_lock_{userId}_{date}`, `voice_usage_{userId}_{date}`, `dalle_daily_count_{date}`, `breaking_push_count_{date}`, `revenuecat_grant:{userId}` (the newest App Store purchase time, the latest one a refund ended and the latest refund reversal, kept apart for subscriptions and lifetime, what the App Store still owes with any grace period after it, when an expiry last ended a temporary grant, and whether RevenueCat has listed a Gold product for the account, `{ subscriptionPurchasedAt, subscriptionEndedAt, subscriptionReversedAt, subscriptionUntil, subscriptionTrial, graceUntil, lifetimePurchasedAt, lifetimeEndedAt, lifetimeReversedAt, lifetime, temporaryEndedAt, hadPlan }`), `revenuecat_turn:{userId}` (one account's turn for RevenueCat events and syncs, `{ until, owner }`)
- Used by: index.js, troy-chat.js, stack-signal-processor.js, stack-signal-push.js, revenuecat-webhook.js

### api_keys
- `id` (UUID, PK), `user_id` (UUID, FK→profiles)
- `key_hash` (text, SHA-256), `tier` (text: free/pro/enterprise), `rate_limit` (int)
- `last_used_at` (timestamptz), `request_count` (int)
- Used by: auth.js

### etf_daily_cache
- `symbol` (text), `date` (date), OHLCV data
- Used by: etf-prices.js

### etf_ratios
- Calibrated ETF-to-spot conversion ratios by date
- Used by: etf-prices.js

---

## 5. External Services

| Service | Purpose | Env Var(s) | Used In |
|---------|---------|-----------|---------|
| **Supabase** | PostgreSQL database + auth | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | lib/supabase.js (everywhere) |
| **Google Gemini** | AI chat, daily briefs, receipt scanning, news search, commentary | `GEMINI_API_KEY` | intelligence.js, troy-chat.js, scan-receipt.js, stack-signal-processor.js |
| **Anthropic Claude** | Editorial summaries for Stack Signal | `ANTHROPIC_API_KEY` | ai-router.js, stack-signal-processor.js |
| **OpenAI** | DALL-E image generation, Whisper STT | `OPENAI_API_KEY` | ai-router.js, troy-chat.js (transcribe) |
| **ElevenLabs** | Text-to-speech (Troy's voice) | `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | troy-chat.js (speak) |
| **Yahoo Finance** | Primary spot prices (GC=F, SI=F futures) + ETF historical data | None (public) | price-fetcher.js, price-consensus.js, etf-prices.js |
| **MetalPriceAPI** | Fallback spot prices (all 4 metals) + Pt/Pd supplement | `METAL_PRICE_API_KEY` | price-fetcher.js |
| **Stripe** | Billing, subscriptions | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_GOLD_MONTHLY_PRICE_ID`, `STRIPE_GOLD_YEARLY_PRICE_ID`, `STRIPE_GOLD_LIFETIME_PRICE_ID` | stripe.js |
| **RevenueCat** | iOS in-app purchase webhooks, and the REST API for the sync route and TRANSFER | `REVENUECAT_WEBHOOK_SECRET`, `REVENUECAT_SECRET_KEY` | revenuecat-webhook.js |
| **Expo Push** | Mobile push notifications | None (expo-server-sdk) | push.js, index.js, stack-signal-push.js, comex-scraper.js, price-alert-checker.js |
| **X (Twitter)** | Auto-tweet Stack Signal articles (@troystack_) | `X_CONSUMER_KEY`, `X_CONSUMER_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_SECRET` | auto-tweet.js |
| **CME Group** | COMEX warehouse XLS reports | None (public URLs) | comex-scraper.js |
| **Dealer websites** | Price scraping (APMEX, JM Bullion, SD Bullion, Money Metals Exchange) | `APMEX_AFFILIATE_ID`, `JMB_AFFILIATE_ID`, `SDB_AFFILIATE_ID`, `AWIN_PUBLISHER_ID`, `MMX_AFFILIATE_ID` | dealerScraper.js |

---

## 6. Environment Variables

| Variable | Required | Used In | Description |
|----------|----------|---------|-------------|
| `PORT` | No (default 3000) | index.js | Server port |
| `SUPABASE_URL` | Yes | lib/supabase.js | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | lib/supabase.js | Supabase service role key |
| `GEMINI_API_KEY` | Yes | intelligence.js, troy-chat.js, scan-receipt.js, stack-signal-processor.js | Google Gemini API key |
| `ANTHROPIC_API_KEY` | Yes | ai-router.js | Anthropic Claude API key |
| `OPENAI_API_KEY` | Yes | ai-router.js, troy-chat.js | OpenAI API key (DALL-E + Whisper) |
| `ELEVENLABS_API_KEY` | Yes | troy-chat.js | ElevenLabs TTS API key |
| `ELEVENLABS_VOICE_ID` | Yes | troy-chat.js | ElevenLabs voice ID (Brad) |
| `METAL_PRICE_API_KEY` | Yes | price-fetcher.js, prices.js | MetalPriceAPI key |
| `GOLD_API_KEY` | No | price-fetcher.js | GoldAPI.io fallback key |
| `STRIPE_SECRET_KEY` | Yes | stripe.js | Stripe secret key |
| `STRIPE_WEBHOOK_SECRET` | Yes | stripe.js | Stripe webhook signing secret |
| `STRIPE_GOLD_MONTHLY_PRICE_ID` | Yes | stripe.js | Stripe price ID for Gold monthly |
| `STRIPE_GOLD_YEARLY_PRICE_ID` | Yes | stripe.js | Stripe price ID for Gold yearly |
| `STRIPE_GOLD_LIFETIME_PRICE_ID` | Yes | stripe.js | Stripe price ID for Lifetime |
| `REVENUECAT_WEBHOOK_SECRET` | Yes | revenuecat-webhook.js | RevenueCat webhook secret. Without it every RevenueCat event is refused. |
| `REVENUECAT_SECRET_KEY` | Yes, before migration 006 | revenuecat-webhook.js | RevenueCat secret API key (v1). Without it POST /v1/revenuecat/sync answers 503, a TRANSFER is only logged, App Store Gold past its expiry isn't settled and checkout points the account to the App Store, and the free week check reads only the purchase record and Stripe. Never logged. |
| `REVENUECAT_SANDBOX_LIFETIME_USERS` | No | revenuecat-webhook.js | Account ids, comma separated, allowed a sandbox lifetime purchase, such as the App Review account. Empty means none. |
| `INTELLIGENCE_API_KEY` | Yes | intelligence.js, push.js, vault-watch.js | Admin API key for cron triggers |
| `APMEX_AFFILIATE_ID` | No | dealerScraper.js | APMEX affiliate partner ID (direct, `custid=` param) |
| `JMB_AFFILIATE_ID` | No | dealerScraper.js | JM Bullion affiliate ID (direct, `ref=` param) |
| `SDB_AFFILIATE_ID` | No | dealerScraper.js | SD Bullion affiliate ID (direct, `afmc=` param) |
| `AWIN_PUBLISHER_ID` | No | dealerScraper.js | Awin publisher ID — shared across all Awin merchants (TroyStack = 2844460) |
| `MMX_AFFILIATE_ID` | No | dealerScraper.js | Money Metals Exchange Awin merchant ID (88985); pairs with `AWIN_PUBLISHER_ID` to build the Awin cread.php redirect |
| `MIN_VERSION_IOS` | No | min-version.js | Minimum iOS app version |
| `MIN_VERSION_ANDROID` | No | min-version.js | Minimum Android app version |
| `MIN_VERSION_MESSAGE` | No | min-version.js | Force-update message text |
| `MIN_VERSION_ENFORCED` | No | min-version.js | "true" to enforce version gate |
| `YOUTUBE_API_KEY` | No | intelligence-scraper.js | YouTube Data API v3 key for channel scraping |
| `X_CONSUMER_KEY` | No | auto-tweet.js | X (Twitter) API consumer key |
| `X_CONSUMER_SECRET` | No | auto-tweet.js | X (Twitter) API consumer secret |
| `X_ACCESS_TOKEN` | No | auto-tweet.js | X (Twitter) API access token |
| `X_ACCESS_SECRET` | No | auto-tweet.js | X (Twitter) API access secret |
| `TROY_ASK_LIMIT` | No (default 3) | routes/troy-ask.js | Visitor answers per rolling 24 hours |
| `TROY_ASK_DAILY_BUDGET` | No (default 200) | routes/troy-ask.js | Visitor answers across everyone per UTC day |

---

## 7. Voice Pipeline

### TTS — POST /v1/troy/speak
1. Validate userId (UUID), text (non-empty, ≤4000 chars)
2. Check subscription tier (Gold/Lifetime only)
3. Check daily voice cap (app_state: `voice_usage_{userId}_{date}` — America/New_York timezone)
   - Free: 1/day, Gold/Lifetime: 20/day
   - Shared counter with /transcribe
4. Run `sanitizeTTSText(text)`:
   - Remove markdown (`**`, `*`, `_`)
   - Expand abbreviations (oz→ounces, ASE→American Silver Eagle, AGE→American Gold Eagle, pt→platinum, pd→palladium)
   - Expand slash patterns ($30/oz→"30 dollars an ounce")
   - Expand acronyms (Fed→"the Fed", GDP→"G D P", CPI→"C P I", BRICS→"BRICKS", etc.)
   - Historic years (1971, 2008, 1934 → spoken words)
   - Strip trailing zeros ($10.00→$10)
   - Convert dollar amounts to words via `number-to-words` ($4,657.59→"four thousand six hundred fifty-seven dollars and fifty-nine cents")
   - Convert large numbers (commas and plain 4+ digit)
   - Convert percentages (122.7%→"one hundred twenty-two point seven percent")
   - Convert ranges/ratios, plus/minus signs
   - Remove parenthetical percentages, URLs, bullets, special chars
   - Collapse whitespace
5. **Audio cache check** (`src/services/tts-cache.js`): content-addressed lookup in the private `troy-voice-cache` Supabase Storage bucket. Key path: `{SANITIZER_VERSION}/{provider}/{voice}/{model}-{format}/{sha256(sanitizedText)}.mp3` — provider/voice/model/format come from the provider module's `cacheKeyParts()`; `SANITIZER_VERSION` (`'v2'` since 2026-08-01, const above `sanitizeTTSText` in troy-chat.js) must be bumped whenever the sanitizer's output can change. On hit: cached bytes served buffered with Content-Length (both `?stream=1` and buffered callers), `cache: hit` in log. Quota semantics unchanged — hits still consume a daily slot. Storage errors are logged and swallowed; the cache never blocks synthesis.
6. Call `getTTSProvider().tts({ text: cleanText })` — provider chosen by `VOICE_PROVIDER` env var, default `elevenlabs` (ElevenLabs `/v1/text-to-speech/{voiceId}`, model `eleven_turbo_v2_5`). See §14.
7. Stream the provider's `audioStream` (audio/mpeg) back to client
8. **Audio cache store**: buffered path only — after a clean drain and delivery, fire-and-forget upload of the MP3 (`cache: stored|store-failed` in log). Streaming-path store deferred (Phase A scope).
9. Increment voice usage counter

**troy-voice-cache bucket:** private (`public: false`), 10MB/file limit, `audio/mpeg` only, no client RLS grants — service-role access exclusively, created by `scripts/create-voice-cache-bucket.js` (idempotent). Cached audio speaks user financial data; it is served only through the authed endpoint, never via URLs. A daily cron evicts objects older than 30 days (`cleanupExpired()` — see §3).

### STT — POST /v1/troy/transcribe
1. Validate userId (UUID), check audio file exists (multer, 10MB limit)
2. Check subscription tier + daily voice cap (same shared counter)
3. Call `getSTTProvider().stt({ audioBuffer, mimeType, filename })` — provider chosen by `STT_PROVIDER` env var, default `openai` (Whisper-1, language=en). See §14.
4. Return `{ text: "transcribed text" }`
5. Increment voice usage counter

---

## 8. Stack Signal

### Article Pipeline (cron every 15 min, one article per open slot)
0. **Slots:** the day's 8 feed articles (`DAILY_CAP`, counted in app_state `commentary_daily_count` by UTC date) open one at a time, every 3 hours from 00:00 UTC (`slotsOpenAt()`). A slot nobody used stays open, a run writes at most one article (`MAX_PER_RUN`), and articles go out at least 90 minutes apart (`MIN_GAP_MS`, from the newest feed article). A run with no open slot, or inside the gap, stops before fetching or any model call, and so does a tick that starts while the last run is still going (one run at a time per process, since the crons assume a single API instance). A failed read of the count or of recent feed articles stops the run, and a failed save of the count publishes nothing.
1. `rss-fetcher.js` fetches from the RSS feeds (Kitco, Seeking Alpha, Mining.com, Reuters, Zero Hedge, Yahoo Finance, Google News), keeping items dated in the last 24 hours. Items with no date or a date that doesn't parse are left out
2. Deduplicates against articles from the last 7 days by source URL and exact title (the whole-table read hit the API's 1,000-row cap), then drops links in app_state `stack_signal_passed`. The top 5 by `signal_score` go on to scoring. Since a feed can re-date an item older than that week, `findWrittenLinks()` first looks those 5 up across the whole table, one `sources` containment query per link. Any already written up are dropped and sit out a day with nothing taking their place, and a failed lookup stops the run before scoring
3. Clusters related articles via Gemini, given the titles of feed articles from the last 24 hours. Articles on the same story share a cluster, and a story only one article covers can stand alone. A cluster that only repeats one of the recent stories comes back with `already_covered: true` and isn't written. A `[]` reply means nothing new. If clustering fails while there are recent titles, the run writes nothing rather than fall back to the top article
   - **Set aside:** `stack_signal_passed` holds links with the time each can come back (newest 400). Every scored article that isn't in a fresh cluster (covered, scored under 50, or used by no cluster) waits 24 hours, so the same five headlines can't hold the pool every run. After a failed clustering call the run's articles wait an hour. Fresh clusters that missed the run's one slot stay in play. A failed read of that list skips the write so it isn't wiped
4. **Feed articles:** `writeFeedReaction()` (Gemini Flash) writes 400-800 word feed articles with depth requirements (historical context, physical market connection, purchasing power framing, forward-looking close)
   - A draft under 2,500 chars (`MIN_ARTICLE_CHARS`), an empty one, or one whose call fails (a timeout, a quota error, a dropped connection) is skipped before it's counted, so it doesn't use the slot, and the save guard drops anything shorter as before. A failed call is logged and doesn't end the run. The run then drafts the next fresh cluster, up to 2 drafts a run (`MAX_DRAFTS_PER_RUN`, failed calls included), and the thrown-away cluster's articles wait an hour so the stories behind it get the next run
5. Generates/assigns image (DALL-E gated by `USE_DALLE = false` flag; pool fallback)
6. Saves feed articles to `stack_signal_articles` table (`is_stack_signal=false`). Tweet text and the `tweet_queue` entry happen only while `X_DISTRIBUTION_ENABLED` is true, and it's false, so neither runs today
7. Calls `maybePushStackSignalAlert()` for the top article scored 85+, which returns at once while pushes are disabled in stack-signal-push.js
8. **Claude daily synthesis editorial, off.** `generateClaudeDailySynthesis()` no longer runs from the pipeline. It couldn't save, because `stack_signal_articles_category_check` doesn't allow `category='synthesis'`, so each night paid for up to three Sonnet drafts that were thrown away. The 6:15 AM flagship and the weekday evening edition cover the day. The function stays exported for a manual run, and turning it back on needs `synthesis` added to that check first.

### Synthesis Types
- **daily** (6:15 AM EST): Morning market digest
- **evening** (4:30 PM EST weekdays): Post-market close recap
- **weekly_recap** (5:00 PM EST Fridays): Week in review
- **weekly_preview** (6:15 AM EST Mondays): Week ahead preview
- **monthly_recap** (5:00 PM EST last day): Month-end review
- **yearly_recap** (10:00 AM EST Jan 1): Year-in-review

### Push Tiers (stack-signal-push.js)
- Score 85-89: Market Alert (paid users only)
- Score 90-94: Breaking News (paid users only)
- Score 95-100: Critical Alert (ALL users)
- Emergency override: Score 99+ with keywords (1 extra push, 3/day hard ceiling)
- Daily cap tracked via `breaking_push_count_{date}` in app_state

---

## 9. Push Notifications

### Token Management
- Registered via POST /v1/push/register (UUID validated since 2026-04-07)
- Auto-deleted when Expo returns `DeviceNotRegistered`
- Deduped by user_id (most recent token per user for daily brief push)

### Daily Brief Push (index.js cron, 6:35 AM EST)
1. Fetch all Gold/Lifetime users from profiles
2. Atomic lock per user per day (`daily_brief_lock_{userId}_{date}` in app_state)
3. Generate daily brief + portfolio intelligence
4. Check notification_preferences (daily_brief flag)
5. Push dedup (`daily_push_{userId}_{date}` in app_state)
6. Send via Expo with first sentence of brief as body
7. 2-second delay between users (Expo rate limit)

### Price Alert System (every 5 min)
1. Fetch all enabled, non-triggered alerts
2. Compare against current spot prices
3. If triggered: send push, mark triggered, log to notification_log

### Breaking News (admin endpoint)
1. Insert to breaking_news table
2. Fetch all push tokens with user_id
3. Filter out users with breaking_news=false in notification_preferences
4. Dedup by user_id (one token per user)
5. Batch send via Expo

---

## 10. Affiliate Integration

### detectPreviewContent() (troy-chat.js)
Returns preview hints for the mobile app UI based on Troy's response text:

| Type | Trigger Keywords | Data Returned |
|------|-----------------|---------------|
| `portfolio` | "your stack", "portfolio", "holdings", "total value" | Holdings, totalValue, totalGain |
| `purchasing_power` | "purchasing power", "barrels of oil", "buying power" | Purchasing power data |
| `cost_basis` | "cost basis", "average cost", "break even" | Holdings array |
| `chart` (ratio) | "gold/silver ratio", "the ratio" | Ratio value |
| `chart` (spot_price) | "gold price", "silver price", "spot price" | Gold/silver prices |
| `dealer_link` (silver) | "silver eagle" | FlexOffers Silver Eagles affiliate URL |
| `dealer_link` (gold) | "gold eagle" | FlexOffers Gold Eagles affiliate URL |

### Affiliate URLs
- **Silver Eagles:** `https://track.flexlinkspro.com/g.ashx?foid=156074.13444.1055589&trid=1546671.246173&foc=16&fot=9999&fos=6`
- **Gold Eagles:** `https://track.flexlinkspro.com/g.ashx?foid=156074.13444.1055590&trid=1546671.246173&foc=16&fot=9999&fos=6`

### Dealer Price Comparison
- Hourly scraping of APMEX, JM Bullion, SD Bullion, Money Metals Exchange *(cron currently disabled in src/index.js; re-enable when affiliate integrations are ready)*
- Products: Silver/Gold Eagles, Maples, Rounds, Bars (various sizes). MMX product URLs + parser are a follow-up — the MMX entry today is scaffolding only (`scrapeMmx` throws).
- Click logging to affiliate_clicks table
- Affiliate partner IDs via env vars. Two patterns:
  - **Direct** (APMEX `custid=`, JM Bullion `ref=`, SD Bullion `afmc=`) — append a query param to the product URL.
  - **Awin redirect** (Money Metals Exchange) — wrap the destination in `https://www.awin1.com/cread.php?awinmid=<merchant>&awinaffid=<AWIN_PUBLISHER_ID>&ued=<encoded_destination>`. `AWIN_PUBLISHER_ID` (2844460) is shared; each Awin merchant gets its own `*_AFFILIATE_ID` env var holding the merchant id.

---

## 11. Intelligence

### Daily Brief Generation (generateDailyBrief)
1. Fetch user holdings + spot prices + today's intelligence briefs + Stack Signal synthesis
2. Build contextData with portfolio metrics
3. Call Gemini 2.5 Flash with Troy system prompt:
   - Conversational, narrative tone
   - Lead with story, not numbers (max 2-3 key numbers)
   - Under 200 words
   - No greetings, no exclamation points, no emojis
   - "your stack" not "your portfolio"
   - Sound natural when read aloud
4. Upsert to daily_briefs table

### Intelligence Generation (runIntelligenceGeneration)
1. Generate 6 Google searches on precious metals topics via Gemini with search grounding
2. Extract structured briefs (title, summary, category, source, relevance_score)
3. Deduplicate against existing briefs for today
4. Cap at 8 briefs/day
5. Insert to intelligence_briefs table

### Portfolio Intelligence (generatePortfolioIntelligence)
- Per-user analysis of holdings performance, allocation, opportunities
- Generated alongside daily brief for Gold/Lifetime users

---

## 12. Admin Health System

Layer 1 of the admin health infrastructure — single canonical endpoint returning structured status across every TroyStack subsystem. Foundation for the admin dashboard, alerting cron, and the planned `@mts/admin-health` npm package shared across the MTS AI factory.

### Endpoints
See `src/routes/admin-health.js` in §1. Summary route is public; `/detailed` and `/:checkId` require the `X-Admin-Auth-Key` header matching `ADMIN_AUTH_KEY`.

### Directory layout
```
src/
  admin/
    health/
      index.js           — orchestrator: runAllChecks, runCheck, getChecks
      define-check.js    — defineCheck() helper: timeout wrapper, error normalization
      checks/
        prices.js             (3 checks)
        content-pipeline.js   (4 checks)
        distribution.js       (5 checks)
        intelligence.js       (4 checks)
        ai-services.js        (4 checks)
        database.js           (3 checks)
        crons.js              (1 check)
        revenue.js            (2 checks)
  routes/
    admin-health.js    — Express router: /v1/admin/health + /detailed + /:checkId
```

### Check definition schema

Every check is produced by `defineCheck()`:

```js
const { defineCheck } = require('../define-check');

module.exports = [
  defineCheck({
    id: 'unique_snake_case_id',
    category: 'prices' | 'content_pipeline' | 'distribution' | 'intelligence'
            | 'ai_services' | 'database' | 'crons' | 'revenue',
    label: 'Human Readable Name',
    async run() {
      // Return one of:
      //   { status: 'green' | 'yellow' | 'red',
      //     details: 'short string',
      //     metric?: { value, unit, label } }
      // A throw or 5s timeout is auto-translated to { status: 'unknown', ... }.
    },
  }),
];
```

### Orchestrator behavior
- `runAllChecks()` runs every check via `Promise.allSettled` with a 5 s per-check timeout (enforced inside `defineCheck`).
- Results are never cached — every call hits live sources. Checks are read-only.
- Overall status: red if any red, else yellow if any yellow, else green. If >50% of checks are `unknown`, overall is forced to yellow.

### Adding a new check
1. Pick a category file under `src/admin/health/checks/` (or create a new one — `index.js` auto-loads every `*.js` in that directory).
2. Append a `defineCheck({ id, category, label, run })` to the exported array.
3. The orchestrator picks it up on next server boot (checks are cached after first load; restart to refresh).
4. The boot log (`🩺 [AdminHealth] Endpoint mounted at /v1/admin/health (N checks registered)`) computes `N` dynamically from `getChecks().length` — no string edit needed.

### Market-hours awareness
Two checks (`price_fetcher_freshness`, `key_tables_write_freshness`) import `areMarketsClosed()` from `price-fetcher` and relax their staleness caps when markets are closed (Fri 5 PM ET → Sun 6 PM ET). Price data is legitimately frozen during those windows; without the relaxation the endpoint would flatline red every weekend.

### Known-red checks (intentional)
- `intelligence_youtube_status` — hardcoded red until ESM import in youtube-transcript is fixed
- `intelligence_reddit_status` — hardcoded red until fetch errors are resolved

These document current state; once the underlying issue is fixed, remove the hardcode / let the live probe take over.

### Reference
Full canonical schema lives in the project knowledge file `mts-admin-health-system-spec.md`. Adhere to it when porting this into the shared `@mts/admin-health` package.

---

## 13. Finance Dashboard (Phase 1 — data layer)

Nightly cost snapshot across every vendor we spend money with. Runs at **2:00 AM America/New_York** via cron in `src/index.js`. Writes one row per source per day to the `cost_snapshots` table (upsert on `(snapshot_date, source)` so re-runs are idempotent). API endpoints and UI land in Phase 2.

### Directory layout
```
src/admin/finance/
  index.js              — orchestrator: runAllCostSources, runCostSource, getCostSources
  define-source.js      — defineCostSource() helper: 15 s timeout, error normalization, cents→dollars conversion
  sources/
    anthropic.js                (manual,   ai_inference)       — env var ANTHROPIC_MONTHLY_ESTIMATE (Admin API is Teams+/Enterprise only)
    anthropic-api.js.disabled   — preserved two-endpoint (usage_report + cost_report) implementation; rename to .js after plan upgrade
    railway.js                  (manual,   infrastructure)     — env var RAILWAY_MONTHLY_ESTIMATE (billing API unstable on Hobby)
    railway-api.js.disabled     — preserved GraphQL implementation; rename to .js after plan upgrade + re-verify field path
    vercel.js                   (manual,   infrastructure)     — env var VERCEL_MONTHLY_ESTIMATE (no Usage API on Hobby)
    vercel-api.js.disabled      — preserved /v11/usage implementation; rename to .js after plan upgrade to Pro
    elevenlabs.js               (api,      ai_inference)       — /v1/user/subscription
    supabase-manual.js          (manual,   infrastructure)     — env var SUPABASE_MONTHLY_ESTIMATE
    metalpriceapi-manual.js     (manual,   infrastructure)     — env var METALPRICEAPI_MONTHLY_ESTIMATE
    openai-manual.js            (manual,   ai_inference)       — env var OPENAI_MONTHLY_ESTIMATE
    gemini-manual.js            (manual,   ai_inference)       — env var GEMINI_MONTHLY_ESTIMATE
    apple-revenue.js            (derived,  payment_processing) — counts active subs; Phase 2 will wire real revenue
```

Only `*.js` files are auto-loaded by the orchestrator (`readdirSync` + `endsWith('.js')`), so `*.disabled` files are inert placeholders preserving code for future plan upgrades.

### Source contract

Each source is produced by `defineCostSource({ id, category, label, source_type, fetch })`. `fetch()` must resolve with:

```js
{
  amount_cents: 12345,        // integer — MANDATORY
  units?: 1234567,            // integer — optional (tokens, chars, invocations, subs, etc.)
  unit_type?: 'tokens',
  details?: 'Short human-readable summary',
  raw_data?: { ... },         // stored in cost_snapshots.raw_data JSONB for later inspection
}
```

The wrapper converts `amount_cents` → `amount_usd` (decimal string, 4 dp) before the row lands in the DB. Throws become a row with `amount_usd='0.0000'` and `details` prefixed `"ERROR: …"`. One bad source never blocks the others — `Promise.allSettled` + per-source try/catch.

### source_type values
- `api` — real-time hit to the vendor's billing/usage API
- `manual` — reads a `*_MONTHLY_ESTIMATE` env var; update monthly from the vendor dashboard
- `derived` — computed from our own DB state (Apple fees in Phase 1); flagged for the UI to render differently

### Cron + destination
- Schedule: `'0 2 * * *'` America/New_York
- Table: `cost_snapshots` (create via migration, see below)
- Upsert key: `(snapshot_date, source)` — re-running the day is safe
- Boot log: `💰 [Finance] Scheduled: daily at 2:00 AM EST`

### Adding a new source
1. Drop a file into `src/admin/finance/sources/` that `module.exports = defineCostSource({...})`.
2. Server restart picks it up on next boot (sources are cached after first load).
3. Document any new env vars in `.env.example`.

### Required migration (not yet run)
The `cost_snapshots` and `revenue_snapshots` tables must exist before the cron can write. See the migration SQL in the Phase 1 handoff. Until then the orchestrator still computes results in memory — `upsert_error` in the summary signals the missing table.

### Manual trigger + health surface
- `POST /v1/admin/finance/run-now` (admin-auth) invokes `runAllCostSources()` on demand — useful for testing and same-day backfill. Returns the full orchestrator envelope.
- `GET /v1/admin/finance/costs/latest` (admin-auth) returns the newest `cost_snapshots` rows ordered by spend.
- Two admin-health checks live in `src/admin/health/checks/finance.js` (category `crons`): `finance_cron_last_run` (snapshot freshness — green <28h, yellow <48h, red ≥48h) and `finance_sources_health` (error ratio on latest snapshot).

### Known gaps (Phase 1)
- **Anthropic, Vercel, Railway are manual** until the corresponding plan upgrades. Each has its original API implementation preserved as `*-api.js.disabled` alongside the manual stub — restoration is a simple rename + re-verify of live endpoint shape.
- ElevenLabs tier base price is hard-coded; overages aren't captured (API doesn't expose them cleanly).
- `apple_fees` returns 0 until Phase 2 wires real revenue through `revenue_snapshots`.
- Vercel + Railway response parsing is defensive — both vendors have shifting schemas; confirm field names against live output in the first cron fire.
- ElevenLabs base pricing is hard-coded per tier; overages aren't captured (API doesn't expose them cleanly).
- `apple_fees` is a placeholder until Phase 2's `revenue_snapshots` is populated.

---

## 14. Voice Provider Abstraction

Pluggable TTS/STT factory so we can swap vendors (e.g. ElevenLabs → Grok) by flipping an env var, with no route-code changes. Same pattern will be extracted to `@mts/voice-kit` for Jewel/Penny/Ace/Sage/Hank.

### Directory layout
```
src/services/voice-providers/
  index.js              — factory: getTTSProvider(), getSTTProvider()
  elevenlabs.js         — TTS adapter (current default; eleven_turbo_v2_5)
  grok.js               — TTS adapter (scaffold — xAI has no public TTS as of 2026-04-22)
  openai-whisper.js     — STT adapter (current default; whisper-1, language=en)
  grok-stt.js           — STT adapter (scaffold — xAI has no public STT as of 2026-04-22)
```

### Env vars
- `VOICE_PROVIDER` — `'elevenlabs'` (default) | `'grok'`. Selects TTS adapter.
- `STT_PROVIDER` — `'openai'` (default) | `'grok'`. Selects STT adapter.
- `ELEVENLABS_API_KEY` / `ELEVENLABS_VOICE_ID` — used when `VOICE_PROVIDER=elevenlabs`.
- `OPENAI_API_KEY` — used when `STT_PROVIDER=openai`.
- `XAI_API_KEY` — used when either provider is set to `grok`.
- `XAI_TTS_ENDPOINT_VERIFIED` / `XAI_STT_ENDPOINT_VERIFIED` — guard flags. Grok adapters throw a clear error until set to `1`, because xAI's TTS/STT endpoints are not yet public. VOICE-2 sets these after confirming the live endpoint shape.

### Canonical TTS interface
`async tts({ text, voiceId, options }) → { audioStream, mimeType, provider, model, charCount, costCents }`

### Canonical STT interface
`async stt({ audioBuffer, mimeType, filename, options }) → { text, provider, model, durationSec, costCents }`

### Sanitization ordering
Text sanitization (`sanitizeTTSText` in `src/routes/troy-chat.js`) runs in the route **before** `provider.tts()` is called. Adapters receive already-cleaned text and must not re-sanitize. This keeps sanitization policy centralized and provider-agnostic.

### Cost tracking hook point
Every provider call returns `costCents`. Routes log it today (`console.log`); future FIN-3 will wire this into the `api_usage_log` table so per-call spend is tracked alongside the nightly vendor snapshots in §13.

### Adding a new provider
1. Drop `src/services/voice-providers/{name}.js` (or `{name}-stt.js`) exporting `tts` / `stt` matching the canonical interface. TTS providers should also export `cacheKeyParts() → { provider, voice, model, format }` mirroring exactly what `tts()` resolves for a route-originated call — this feeds the audio cache key (§7); without it the provider still works but caching is skipped for it.
2. Register its loader in the `KNOWN_TTS` / `KNOWN_STT` map in `index.js`.
3. Add any new env vars to `.env.example`.
4. Flip `VOICE_PROVIDER` / `STT_PROVIDER` — no route or consumer changes required.

### VOICE-2 plan
When xAI publishes TTS/STT (or we swap to any other vendor), the change is: update the URL/request/response in `grok.js` + `grok-stt.js`, set `XAI_*_ENDPOINT_VERIFIED=1`, flip env vars. No route changes.

### Known behaviors
- The `/v1/troy/speak` endpoint buffers audio fully before sending, adding ~1-3s latency vs pure streaming, but ensures `Content-Length` is present for mobile player compatibility (react-native-track-player requires it). If future mobile players support chunked playback, this can be switched back to streaming by piping `ttsResult.audioStream` directly to `res`.

---

## Services Reference

### src/services/podcast.js
- **Purpose:** Podcast v1 — turn the daily flagship Stack Signal article into a public episode of "The Stack Signal: Daily Gold & Silver Brief"
- **Exports:** `generateEpisode({date, force})` (explicit pending/complete state machine — see the podcast_episodes schema section for states, transitions, and the 10-min claim lease; all ownership changes are atomic CAS statements, never read-then-act; `force` = atomic demote of a complete episode then regenerate, with the trade that the episode leaves the feed until finalize or the next heal), `sweepRecentEpisodes(days=3)` (missing-or-pending = work, complete skips; runs post-generation at 11:15 and in the dedicated 12:15 heal cron), `buildEpisodeScript(article)`, `buildEpisodeDescription(article)`, `stripMarkdown(text)`, `BUCKET`, `PODCAST_VOICE`, `CLAIM_LEASE_MINUTES`
- **Dependencies:** supabase, voice-providers/grok (PINNED — never getTTSProvider; voice `leo`, xAI Output-ownership terms), troy-chat.js `sanitizeTTSText`, podcast-title.js `buildEpisodeTitle`
- **Last modified:** 2026-10-28
- **Pipeline:** strip markdown → wrap intro/outro → sanitizeTTSText → grok.tts → upload `episodes/{slug}.mp3` to **troy-podcast** (PUBLIC bucket, 50MB, audio/mpeg + artwork.png, retention FOREVER — permanently excluded from all cleanup crons) → insert `podcast_episodes` row. The title is written after the attempt owns the row and lands at finalize. Triggered by the 11:15 UTC cron hook after the flagship publishes; manual/backfill via `scripts/generate-episode.js [date]`. Artwork: `scripts/generate-podcast-artwork.js` (3000×3000 from the Troy coin SVG, needs `sharp` devDependency). Tests: `test/podcast.test.js`.
- **Disclosure:** the spoken outro ("generated daily by Troy, TroyStack's AI analyst") is the in-audio AI disclosure Apple Podcasts guideline 1.11 requires. Keep it when the outro changes.

### src/services/podcast-title.js
- **Purpose:** Episode titles for The Stack Signal, `{Subject} {Verb} {Key Level} {as|on|while} {Driver} | {Mon D}`, at most 70 characters
- **Exports:** `buildEpisodeTitle(article, {generate})` (never throws; returns `{title, source: 'generated'|'fallback', problems}`), `headlineProblems(headline, source, suffix)`, `fallbackTitle`, `titleSuffix`, `toTitleCase`, `numbersIn`, `sourceText`, `MAX_TITLE_CHARS`
- **Dependencies:** ai-router `callGemini` (`MODELS.flash`, thinking off, one short call a day), take-rules `findTakeBreaks`
- **Last modified:** 2026-10-28
- **Rules:** the model writes only the headline, from the one-liner, the first paragraph and `gold_price_at_publish` / `silver_price_at_publish`; the code adds the America/New_York date. A headline is refused for any number the notes don't state (gold-sized dollar amounts, $1,000 and up, also match their whole-dollar rounding, which only a dollar amount can match, and silver stays to the cent; an all-caps word the notes use passes like a listed acronym; spelled numbers and ordinals like "third" or "half" match digits; "percent" matches %; million and billion scale the number), AI (GenAI and OpenAI included), bot, chatbot or algorithm, a dash or a spaced hyphen, `!` or `?`, leftover JSON characters, fewer than three words, an all-caps word outside the acronym list, a trade call (each comma clause is read as its own sentence; a clause opening on a bare order like "Buy Before the Fed" counts, so do "Stackers Should Buy", "a buy" with up to two words between, and a move called an opportunity, a chance for stackers or an entry point, while sell-off, sell orders, buy-side, wait-and-see, opportunity cost and "makes a record buy" stay reporting), or running past 70 characters with the date. One refusal gets one retry that names the broken rule; a second refusal or any provider error gives `Gold $4,057, Silver $53.77: Daily Brief | Oct 28`, or the dash-free dated title when the prices are missing. A broken or null model reply parses to an empty headline, never the raw text. Tests: `test/podcast-title.test.js`.
- **`--force`:** keeps the title the published episode already has, so regenerating audio never replaces 014's checked titles or gives an older episode a news title. The heal of a crashed `--force` keeps it too: a new row starts with an empty title, and a stale claim keeps any title its row already holds.

### src/services/tts-cache.js
- **Purpose:** Content-addressed MP3 cache for `/v1/troy/speak` — synthesize once, serve stored bytes on identical requests (Phase A)
- **Exports:** `BUCKET`, `TTL_DAYS`, `buildCacheKey({sanitizedText, version, provider, voice, model, format})`, `get(key)`, `put(key, buffer)`, `cleanupExpired({ttlDays})`
- **Dependencies:** node:crypto, supabase (service role)
- **Last modified:** 2026-07-31
- **Failure policy:** `get()` → null, `put()` → false on any storage error (logged, swallowed) — cache can never break speech. Bucket: `troy-voice-cache`, private, 30-day TTL via daily cron (§3). Tests: `test/tts-cache.test.js` (`npm test`).

### src/services/price-fetcher.js
- **Purpose:** Fetch, cache, and log spot prices
- **Exports:** `initPriceFetcher()`, `getSpotPrices()`, `getCachedPrices()`, `fetchLiveSpotPrices()`, `logPriceToSupabase()`, `areMarketsClosed()`, `getLastTradingDay()`
- **Dependencies:** axios, supabase, etf-prices
- **Last modified:** 2026-04-14
- **Fetch chain:** Yahoo Finance futures GC=F/SI=F (primary, free/unlimited) → MetalPriceAPI (fallback, all 4 metals) → cached fallback → static fallback. GoldAPI.io removed.
- **Pt/Pd:** Yahoo Finance only covers Au/Ag. Pt/Pd sourced from MetalPriceAPI as supplement when Yahoo is primary, or from last known price_log values.
- **Cache:** In-memory, 90-second TTL (was 10 min). Friday close stored for change calculation, kept in memory and in app_state `friday_close`. A replaced fetch doesn't save one. Writes of the close go out one at a time in the order the closes were made, so a write that stalls can't land after a newer close, and a close replaced before its write's turn isn't written. Fetches don't wait on the write. The startup load keeps whichever close is newer, by when its prices were read live and then when it was saved, so a load that returns late can't replace a newer close a fetch saved in the meantime. Built-in prices never become the close: they aren't saved as one, and a stored close on them isn't loaded. A weekend reading with no close stands the cache in for one, but only once the startup read is back, since the cache would win over the stored close and its change reads as a flat day. `quotedAt` is when the cached prices were last read live and stays put through failed fetches, while `lastUpdated` moves with every fetch. `getSpotPrices()` and `getPriceSnapshot()` readings carry both, as `quotedAt` and `timestamp`. They also carry `live`, which metals' prices the fetch behind them read from a live source, per metal. A metal that falls back to its last known price, like platinum when Yahoo leaves it out and MetalPriceAPI doesn't have it, is `false`. The Friday close keeps it, and the prices and changes the endpoints return are the same as before.
- **Cron:** Every 60 seconds during market hours. Cache update + price_log write both happen on every tick (price_log insert lives inside `fetchLiveSpotPrices` with a >10% spike guard; decimated later).
- **Market hours:** Closed Friday 5PM ET → Sunday 6PM ET

### src/services/price-consensus.js
- **Purpose:** TroyStack Composite Spot Price — verification layer cross-checking the primary cache against an independent Yahoo Finance call
- **Exports:** `calculateCompositePrice()`, `updateCompositePrice()`, `getCompositePrice()`
- **Dependencies:** axios, supabase, price-fetcher (`areMarketsClosed`, `getCachedPrices`)
- **Sources:** Source 1 = price-fetcher cache (Yahoo/MetalPriceAPI); Source 2 = independent Yahoo Finance cross-check
- **Divergence warning:** Logs `[Composite] WARNING:` if cache and cross-check diverge by > 1% for gold or silver
- **Composite calculation:** Median of available sources per metal. Reports spread_pct, confidence, source detail.
- **Storage:** `app_state` key `composite_spot_latest` (JSON). In-memory cache with Supabase fallback.
- **Cron:** every 5 min during market hours, every 15 min off-hours
- **Endpoint:** `GET /v1/prices/composite` (in prices.js)

### src/services/price-log-decimator.js
- **Purpose:** Nightly decimation of `price_log` to keep the table bounded while preserving analytic fidelity
- **Exports:** `decimatePriceLog()`
- **Dependencies:** supabase
- **Tiers:** last 24h raw 60s (untouched) → 24h–30d one row per 5-min bucket (closest to bucket start) → 30d–365d one row per hour (closest to top-of-hour) → older than 365d one row per ET calendar day (closest to 16:00 America/New_York)
- **Safety:** Per-pass candidate count; if >50,000 rows the pass aborts with a `console.error` — Jon runs a one-off manual decimation first. Mark-then-delete ordering keeps a survivor at all times (supabase-js has no transactions). Survivors stamped with `decimated_to` so future passes skip them.
- **Cron:** `0 3 * * *` America/New_York (3:00 AM EST nightly)
- **Migration required:** see migration note at the end of the file (adds `decimated_to` column + 2 indexes)

### src/services/etf-prices.js
- **Purpose:** Convert ETF prices to estimated spot via calibrated ratios
- **Exports:** `fetchAllETFs()`, `getRatioForDate()`, `slvToSpotSilver()`, `gldToSpotGold()`, `ppltToSpotPlatinum()`, `pallToSpotPalladium()`
- **Dependencies:** yahoo-finance2, supabase
- **Last modified:** 2026-02-23

### src/services/ai-router.js
- **Purpose:** Unified AI model routing (Gemini, Claude, DALL-E)
- **Exports:** `callGemini()`, `callClaude()`, `generateImage()`, `MODELS`
- **Dependencies:** axios, @anthropic-ai/sdk
- **Last modified:** 2026-02-27

### src/services/rss-fetcher.js
- **Purpose:** Fetch precious metals news from ~41 RSS feeds with signal scoring
- **Exports:** `fetchNewArticles()`, `scoreArticle()`, `RSS_FEEDS`
- **Dependencies:** axios, fast-xml-parser, supabase
- **Last modified:** 2026-04-16
- **Feed categories:** 8 original feeds + 11 direct RSS feeds (Mining.com, Silver Doctors, GoldSeek, BullionStar, Mises, Sprott, Gold Telegraph, MarketWatch, Reuters, CNBC, ZeroHedge) + 22 Google News query feeds (gold/silver/COMEX/Fed/CPI/PPI/Bessent/etc.)
- **Signal scoring** (`scoreArticle()`): 0-100 score per article. Base 40 + source authority (+20 Bloomberg/Reuters/WSJ/Kitco, +10 mid-tier) + keyword density (cap +30) + recency (+10 if <1h) + breaking keywords (+20) - novelty penalty (-20 if >60% word overlap with existing)
- **Parallel fetch:** All feeds via `Promise.allSettled` with 10s timeout per feed; one slow feed doesn't block others
- **Pipeline filter:** Only articles with `signal_score >= 50` proceed to Gemini scoring. Max 5 per run. Articles scoring `>= 90` flagged as urgent.

### src/services/stack-signal-processor.js
- **Purpose:** Stack Signal article pipeline + synthesis generation
- **Exports:** `runStackSignalPipeline()`, `generateStackSignal(type)`
- **Dependencies:** supabase, ai-router, rss-fetcher, price-fetcher, stack-signal-push
- **Last modified:** 2026-03-28

### src/services/auto-tweet.js
- **Purpose:** Queue-based tweet posting for Stack Signal articles via @troystack_
- **Exports:** `enqueueTweet(article, batchIndex?)`, `processTweetQueue()`, `getClient()` — shared TwitterApi client
- **Dependencies:** twitter-api-v2, supabase, stack-signal-processor (sanitizeTweetText — lazy require)
- **Queue table:** `tweet_queue` — articles enqueued with scheduled_for time, processed by cron
- **`enqueueTweet()`:** Called by pipeline after saving an article. Urgent (signal_score >= 90): scheduled for now. Normal: 20-90 min delay + 15 min spacing per batch position.
- **`processTweetQueue()`:** Called by cron every 5 min. Picks ONE ready tweet (urgent first, then FIFO). Posts via Twitter v2, marks `posted = true`, records `tweet_id`. Leaves failures in queue for retry.
- **Daily cap:** 15 tweets/day via `app_state` key `tweet_count_${YYYY-MM-DD}` (America/New_York)
- **Tweet assembly:** Sanitizes `tweet_text` via `sanitizeTweetText()`, trims to 255 chars (280 - 23 t.co - 2 `\n\n`), appends article URL
- **Credential check:** skips silently if X_* env vars missing
- **Cron:** `*/5 * * * *` (every 5 minutes)

### src/services/weekly-thread.js
- **Purpose:** Generate and post a 5-7 tweet weekly recap thread to @troystack_ every Sunday 6 PM ET
- **Exports:** `generateAndPostWeeklyThread()`, `isoWeekKey(date?)`
- **Dependencies:** supabase, ai-router (Gemini Flash), price-fetcher, auto-tweet (reuses client)
- **Flow:** dedup by ISO week (`weekly_thread_${YYYY-WW}`) → fetch top 10 Stack Signal articles from last 7 days → fetch current spot + 7-day-ago price_log for weekly change → Gemini Flash JSON array of tweets → post thread (first standalone, rest via `in_reply_to_tweet_id`) with 1s delay between tweets → save root tweet id to app_state
- **Cron:** `0 22 * * 0` (Sundays 22:00 UTC = 6 PM ET)

### src/services/stack-signal-push.js
- **Purpose:** Push notifications for high-scoring Stack Signal articles
- **Exports:** `sendSignalPush()`
- **Dependencies:** supabase, push.js
- **Last modified:** 2026-03-11

### src/services/intelligence-scraper.js
- **Purpose:** Monitor YouTube, X (Twitter), and Reddit for precious metals community discussions. Extract claims, price targets, sentiment via Gemini Flash. Save to `troy_intelligence` table.
- **Exports:** `scrapeYouTubeChannels()`, `scrapeTwitterAccounts()`, `scrapeReddit()`, `getTopIntelligence(limit?)`, `YOUTUBE_CHANNELS`, `TWITTER_ACCOUNTS`, `REDDIT_SUBREDDITS`
- **Dependencies:** axios, supabase, ai-router (Gemini Flash), youtube-transcript, auto-tweet (getClient for Twitter API)
- **YouTube channels:** Arcadia Economics, Zang International, Mike Maloney, Kitco News, Peter Schiff, The Rich Dad Channel, Miles Franklin Media, Rule Investment Media, Silver Dragons, Silver Slayer
- **Twitter accounts:** @DaveHcontrarian, @PeterSchiff, @KingWorldNews, @silverguru22, @GoldTelegraph, @WallStreetSilv, @RobertKiyosaki, @KeithNeumeyer, @SchiffGold, @SilverSqueeze
- **Reddit subreddits:** WallStreetSilver, Gold, Silverbugs, PreciousMetals
- **Dedup:** by `source_url` in `troy_intelligence` table
- **`getTopIntelligence(limit)`:** queries last 24h items ordered by relevance_score DESC, returns formatted string for prompt injection
- **Crons:** YouTube every 4h (`0 */4 * * *`), Twitter every 2h (`0 */2 * * *`), Reddit every 3h (`0 */3 * * *`)

### src/services/troy-context.js
- **Purpose:** What Troy knows about today before anyone asks. The date and time in New York, each metal's move today (from `getSpotPrices().change`, the same figure the app shows), the latest Stack Signal synthesis dated to the minute and the newest Signal headlines from `stack_signal_articles`, as one prompt block. Move lines carry no price, since each route's own CURRENT SPOT already has it, and Troy is told the Signal's figures are as of publication. Long dashes become commas and cut-off one-liners fall back to the commentary. Any part that fails is left out
- **Exports:** `buildMarketBlock({ spot, signal, headlines, now })` (pure), `createMarketContext({ fetchSpot, db, now, waitMs })`, `sharedMarketBlock(spotSnapshot?)` (one shared instance for troy-ask and troy-chat), `plain()`, `usableOneLiner()`
- **Cache:** the moves are read with every question from the price cache (refreshed each minute by the price cron). The Signal read and the headlines read are each kept 5 minutes. A read that fails keeps the last good answer and is tried again after 30 seconds. Questions that arrive during a read share it. No part holds a question for more than 1.5 seconds: a slower read gives way to the last good answer, or no moves for spot, and finishes in the background. A read still running after 10 seconds is taken as hung and the next question starts a fresh one, and an answer that lands after a newer read's is ignored
- **One price reading:** troy-ask reads the price cache once with `getPriceSnapshot()` from price-fetcher.js, and a cache still on its built-in startup prices is read fresh with `getSpotPrices()` first. troy-chat reads once with `getSpotPrices()`, which refreshes a cold or stale cache, and falls back to `getPriceSnapshot()` if that throws. Each passes its one reading to `sharedMarketBlock`, so CURRENT SPOT, the stack totals, STACK MOVES and today's moves come from the same snapshot. While markets are closed the snapshot is the saved Friday close, as `getSpotPrices()` gives the app, so the weekend reads the last session's moves instead of a flat day
- **Fallback prices:** when the reading's source is `static-fallback` or `cached-fallback`, the moves are left out, since their change is measured from prices that aren't today's, and a PRICES RIGHT NOW line tells Troy the feeds are down: built-in prices are placeholders not to quote, and cached ones give the time of the last live price, the reading's `quotedAt`, which failed fetches don't move. The fetcher keeps built-in prices labeled `static-fallback` when the next fetch fails too. A single metal the reading's `live` marks as not read live this time has its move left out the same way, and its line says the change is unavailable, while the other metals keep theirs
- **Tests:** `test/troy-context.test.js`
- **Last modified:** 2026-10-09

### src/services/comex-scraper.js
- **Purpose:** Scrape COMEX warehouse inventory from CME XLS files
- **Exports:** `scrapeComexVaultData()`
- **Dependencies:** axios, XLSX, supabase, push.js
- **Last modified:** 2026-03-26

### src/services/dealerScraper.js
- **Purpose:** Scrape dealer prices (APMEX, JM Bullion, SD Bullion, Money Metals Exchange); build affiliate click-through URLs (§10 for the two URL patterns)
- **Exports:** `scrapeAllDealers()`, `PRODUCTS`, `DEALER_NAMES`, `buildAffiliateUrl()`
- **Dependencies:** cheerio, axios, supabase
- **Last modified:** 2026-04-23 (added Money Metals Exchange via Awin — scaffolding only, product URLs + scraper deferred)

### src/services/price-alert-checker.js
- **Purpose:** Check price alerts and send push notifications
- **Exports:** `checkPriceAlerts()`
- **Dependencies:** supabase, push.js, price-fetcher
- **Last modified:** 2026-03-04

### src/lib/stripe-checks.js
- **Purpose:** Checks the Stripe routes run before acting: the signed-in account from the bearer token, redirect URLs limited to TroyStack sites, campaign tokens, which subscriptions count as live and Gold, which checkouts are lifetime candidates, and whether a checkout's line items sold lifetime
- **Exports:** `signedInUserId(req, supabase)`, `safeRedirect(url, fallback)`, `cleanCampaign(value)`, `liveSubscriptions(subs)`, `subscriptionTier(price, mapPrice, goldProducts)`, `paidLifetimeSessions(sessions)`, `soldLifetime(lineItems, lifetimePriceId, goldProducts)`, `SITE_ORIGINS`
- **Dependencies:** none
- **Last modified:** 2026-10-09

### src/lib/supabase.js
- **Purpose:** Supabase client singleton
- **Exports:** Supabase client instance
- **Dependencies:** @supabase/supabase-js
- **Last modified:** 2026-02-18

### src/scripts/backfill-signal-images.js
- **Purpose:** One-time script to assign pool images to articles with null image_url
- **Usage:** `node src/scripts/backfill-signal-images.js`
- **Last modified:** 2026-03-28
