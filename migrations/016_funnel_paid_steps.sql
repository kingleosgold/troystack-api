-- funnel_counts (010) stops at an open checkout, so a trial started, a plan
-- paid and a free week that turned into a paid plan can't be read beside the
-- steps before them. This widens the step check to take three more steps,
-- which the Stripe webhook counts:
--   trial_start    a completed checkout that started Gold's free week
--   paid           a completed checkout charged now, lifetime or no free week
--   trial_convert  a Gold subscription that went from trialing to active
--
-- Needs 010 first. No row is read, moved or changed, and no grant or policy
-- changes. Every row today passes the wider check. The swap takes a brief lock
-- on funnel_counts, a table of a few dozen rows. Runs on the troystack
-- project through the TroyStack connector. Re-run safe.
--
-- Rollback, once no row uses the new steps:
--   alter table public.funnel_counts drop constraint funnel_counts_step_check;
--   alter table public.funnel_counts add constraint funnel_counts_step_check
--     check (step in ('gold_view', 'plan_tap', 'signup', 'checkout_open'));
--
-- To read the last 30 days end to end:
--   select step, plan, campaign, sum(count) from public.funnel_counts
--   where day > current_date - 30 group by 1, 2, 3 order by 1, 4 desc;

begin;

alter table public.funnel_counts drop constraint if exists funnel_counts_step_check;
alter table public.funnel_counts add constraint funnel_counts_step_check
  check (step in ('gold_view', 'plan_tap', 'signup', 'checkout_open', 'trial_start', 'paid', 'trial_convert'));

commit;
