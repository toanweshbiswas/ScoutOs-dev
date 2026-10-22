-- Newest change wins, per field (offline-first stage 3, docs/powersync.md). The Mac app saves edits on the device
-- first and uploads them when it's online, maybe hours later; meanwhile the same thing may have been changed on
-- the website. So every field people can edit records when it was last changed (field_times: {"name": time}),
-- and an upload only changes a field if its edit is newer (app/api/powersync/upload). Edits made here on the
-- server are stamped with now(); an upload stamps the time it was made on the device (sapienos.edit_time, set for
-- that transaction only).

alter table contacts add column if not exists field_times jsonb not null default '{}';
alter table contact_notes add column if not exists field_times jsonb not null default '{}';
alter table reminders add column if not exists field_times jsonb not null default '{}';
alter table reconnect_cadences add column if not exists field_times jsonb not null default '{}';
alter table contact_groups add column if not exists field_times jsonb not null default '{}';
alter table user_prefs add column if not exists field_times jsonb not null default '{}';

-- The trigger's arguments are the fields it stamps.
create or replace function stamp_field_times() returns trigger language plpgsql as $$
declare
  at timestamptz := coalesce(nullif(current_setting('sapienos.edit_time', true), '')::timestamptz, now());
  newj jsonb := to_jsonb(new);
  oldj jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  f text;
begin
  foreach f in array tg_argv loop
    if tg_op = 'INSERT' or (newj -> f) is distinct from (oldj -> f) then
      new.field_times := coalesce(new.field_times, '{}'::jsonb) || jsonb_build_object(f, at);
    end if;
  end loop;
  return new;
end $$;

drop trigger if exists contacts_field_times on contacts;
create trigger contacts_field_times before insert or update on contacts
  for each row execute function stamp_field_times('starred_at', 'archived_at', 'archived_reason', 'last_reconnected_at');
drop trigger if exists contact_notes_field_times on contact_notes;
create trigger contact_notes_field_times before insert or update on contact_notes
  for each row execute function stamp_field_times('body');
drop trigger if exists reminders_field_times on reminders;
create trigger reminders_field_times before insert or update on reminders
  for each row execute function stamp_field_times('due_at', 'done_at');
drop trigger if exists reconnect_cadences_field_times on reconnect_cadences;
create trigger reconnect_cadences_field_times before insert or update on reconnect_cadences
  for each row execute function stamp_field_times('every_days');
drop trigger if exists contact_groups_field_times on contact_groups;
create trigger contact_groups_field_times before insert or update on contact_groups
  for each row execute function stamp_field_times('name', 'color', 'cadence_days');
drop trigger if exists user_prefs_field_times on user_prefs;
create trigger user_prefs_field_times before insert or update on user_prefs
  for each row execute function stamp_field_times('show_notes', 'show_founder_watch', 'reminder_time');
