// Migration 015 writes down that the API-only tables refuse the public roles.
// This reads the file so a later edit can't drop a table, loosen a policy or
// make one permissive without a red build.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '015_rls_deny_policies.sql'), 'utf8');
const body = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const TABLES = ['funnel_counts', 'news_title_backup', 'recap_title_backup', 'signal_image_url_backup'];

test('015 adds one restrictive deny-all policy per API-only table', () => {
  for (const t of TABLES) {
    const re = new RegExp(
      `create policy ${t}_no_public on public\\.${t}\\s+as restrictive for all to anon, authenticated\\s+using \\(false\\) with check \\(false\\);`
    );
    assert.match(body, re, `${t} policy missing or changed`);
    assert.match(body, new RegExp(`drop policy if exists ${t}_no_public on public\\.${t};`), `${t} is not re-run safe`);
  }
  assert.strictEqual((body.match(/create policy/g) || []).length, TABLES.length);
});

test('015 never grants, never touches rows and never names service_role', () => {
  assert.doesNotMatch(body, /\bgrant\b/i);
  assert.doesNotMatch(body, /\bas permissive\b/i);
  assert.doesNotMatch(body, /\b(insert|update|delete|truncate|drop table|alter table)\b/i);
  assert.doesNotMatch(body, /service_role/);
  assert.doesNotMatch(body, /using \(true\)|with check \(true\)/i);
});

test('015 runs in one transaction', () => {
  assert.match(body, /^begin;/m);
  assert.match(body, /^commit;/m);
});
