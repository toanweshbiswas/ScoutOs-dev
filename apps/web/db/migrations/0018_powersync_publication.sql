-- PowerSync (offline-first sync, see docs/powersync.md) streams changes from these tables through logical
-- replication. A publication only names the tables; nothing is sent until PowerSync connects. Which rows each
-- user gets is decided by the sync rules (powersync/sync-streams.yaml): only their own. Server-only tables
-- (sessions, device tokens, sign-in codes, admin data, pending photos) are not published.
do $$
begin
  if current_setting('wal_level') = 'logical' and not exists (select 1 from pg_publication where pubname = 'powersync') then
    create publication powersync for table
      contacts, contact_profiles, contact_lookups, lookups, lookup_enrichment, enrichment_changelog, social_edges,
      contact_notes, reminders, feed_item_state, contact_groups, contact_group_members, contact_relations,
      duplicate_ignores, contact_profile_overrides, reconnect_cadences, contact_statistics, contact_news,
      ask_history, user_prefs, linkedin_accounts, refresh_jobs, avatars, interactions, interaction_participants,
      social_posts;
  end if;
end $$;
