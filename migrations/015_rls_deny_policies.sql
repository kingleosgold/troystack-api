-- funnel_counts and the three backup tables have row-level security on, no
-- policies and no grants to the public roles, so only the API's service role
-- reads or writes them. Supabase's security advisor lists each one every day
-- as "RLS enabled, no policy" because nothing says that on purpose. This adds
-- one restrictive policy per table that refuses anon and authenticated for
-- every command, so the intent is written down and the advisor clears.
--
-- Nothing changes for any caller. With no permissive policy those roles were
-- already refused, the service role bypasses row-level security, and no row
-- is read, moved or changed. Runs on the troystack project through the
-- TroyStack connector after the merge. Re-run safe.
--
-- Rollback:
--   drop policy if exists funnel_counts_no_public on public.funnel_counts;
--   drop policy if exists news_title_backup_no_public on public.news_title_backup;
--   drop policy if exists recap_title_backup_no_public on public.recap_title_backup;
--   drop policy if exists signal_image_url_backup_no_public on public.signal_image_url_backup;

begin;

drop policy if exists funnel_counts_no_public on public.funnel_counts;
create policy funnel_counts_no_public on public.funnel_counts
  as restrictive for all to anon, authenticated
  using (false) with check (false);

drop policy if exists news_title_backup_no_public on public.news_title_backup;
create policy news_title_backup_no_public on public.news_title_backup
  as restrictive for all to anon, authenticated
  using (false) with check (false);

drop policy if exists recap_title_backup_no_public on public.recap_title_backup;
create policy recap_title_backup_no_public on public.recap_title_backup
  as restrictive for all to anon, authenticated
  using (false) with check (false);

drop policy if exists signal_image_url_backup_no_public on public.signal_image_url_backup;
create policy signal_image_url_backup_no_public on public.signal_image_url_backup
  as restrictive for all to anon, authenticated
  using (false) with check (false);

commit;

-- To check it after running, in the same editor:
--   select tablename, policyname, permissive, roles, cmd, qual, with_check
--   from pg_policies where schemaname = 'public' and policyname like '%_no_public';
--   -- four rows, RESTRICTIVE, {anon,authenticated}, ALL, false, false
