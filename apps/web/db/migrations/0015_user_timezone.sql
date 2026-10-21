-- The user's time zone (IANA, e.g. Asia/Kolkata), reported by their browser. The server runs in UTC; "today",
-- when the daily profile limit resets, reminder times and every clock time shown use this zone.
alter table user_prefs add column timezone text;
