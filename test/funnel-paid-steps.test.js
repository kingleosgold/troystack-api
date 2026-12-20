// Migration 016 lets funnel_counts take the steps after an open checkout.
// This reads the file so the step list in the database and the steps the
// webhook counts can't drift apart without a red build.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '016_funnel_paid_steps.sql'), 'utf8');
const body = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const stripeSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'stripe.js'), 'utf8');
const funnelSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'funnel.js'), 'utf8');

const STEPS = ['gold_view', 'plan_tap', 'signup', 'checkout_open', 'trial_start', 'paid', 'trial_convert'];

test('016 keeps every old step and adds the three paid steps', () => {
  const m = /check \(step in \(([^)]*)\)\)/.exec(body);
  assert.ok(m, 'step check missing');
  const listed = m[1].split(',').map((s) => s.trim().replace(/'/g, ''));
  assert.deepStrictEqual(listed, STEPS);
});

test('every step the API counts is one the database takes', () => {
  const counted = [...`${stripeSrc}\n${funnelSrc}`.matchAll(/step: '([a-z_]+)'/g)].map((x) => x[1]);
  const ternary = [...stripeSrc.matchAll(/\? '([a-z_]+)' : '([a-z_]+)'/g)].flatMap((x) => [x[1], x[2]]).filter((s) => s === 'trial_start' || s === 'paid');
  for (const step of [...counted, ...ternary]) assert.ok(STEPS.includes(step), `${step} isn't in 016`);
  assert.ok(ternary.includes('trial_start') && ternary.includes('paid'));
  assert.ok(counted.includes('trial_convert'));
});

test('016 runs in one transaction and touches no rows, grants or policies', () => {
  assert.match(body, /^begin;/m);
  assert.match(body, /^commit;/m);
  assert.doesNotMatch(body, /\b(insert|update|delete|truncate|grant|revoke|policy|drop table)\b/i);
  assert.match(body, /drop constraint if exists funnel_counts_step_check/);
});
