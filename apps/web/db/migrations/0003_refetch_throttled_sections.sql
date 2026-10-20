-- LinkedIn's per-account throttle ("Fuse limit was reached") answered experience/education requests with
-- an error that earlier code read as "no roles", so some profiles were saved with empty sections.
-- Drop those empty source rows (a later fetch re-adds real data without fake "new job" changelog entries)
-- and queue those contacts for another fetch.

delete from lookup_enrichment
 where source = 'linkedin_ext'
   and field_name in ('experience', 'education')
   and value = '[]'::jsonb;

update contact_profiles set linkedin_partial = true
 where linkedin_fetched_at is not null and jsonb_array_length(work_history) = 0;

insert into refresh_jobs (user_id, contact_id, lookup_id, reason)
select distinct on (p.contact_id) p.user_id, p.contact_id, cl.lookup_id, 'stale'
  from contact_profiles p
  join contact_lookups cl on cl.contact_id = p.contact_id
  join lookups l on l.id = cl.lookup_id and l.type = 'linkedin'
 where p.linkedin_fetched_at is not null and jsonb_array_length(p.work_history) = 0
 order by p.contact_id, cl.is_primary desc
on conflict do nothing;

-- Slower, safer defaults: at most 60 full profiles a day.
alter table linkedin_accounts alter column daily_cap set default 60;
update linkedin_accounts set daily_cap = 60 where daily_cap > 60;
