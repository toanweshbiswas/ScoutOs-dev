-- The feed reads the last 30 days of changes per user; index that path (the old index covered notable rows only).
create index if not exists enrichment_changelog_user_created on enrichment_changelog (user_id, created_at desc);
create index if not exists contact_notes_user_contact on contact_notes (user_id, contact_id);
