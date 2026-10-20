-- Sign-in moved to Supabase Auth: accounts (and their Google/Apple identities) live in Supabase's auth schema,
-- so the app's own Google identity table is no longer used. desktop_sign_in_codes stays for the Mac app.
drop table if exists user_identities;
