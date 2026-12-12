-- Full cookie jar for the VM replica. Until now the Mac uploaded only li_at + JSESSIONID, so the VM's requests
-- were missing LinkedIn's device cookies (bcookie, bscookie, lidc, …) that mark the session as "the same known
-- browser". The VM therefore looked like an unrecognized client even with a good IP. The Mac now uploads its whole
-- LinkedIn cookie set (the cookies a browser would send to www.linkedin.com) so the VM presents the same device.
--
-- Stored as an encrypted JSON object {name: value} in the same AES-256-GCM scheme as the other cookie columns
-- (iv|tag|ciphertext); the key stays in the server environment, never in the database. Nullable, so an older Mac
-- app that still uploads only li_at/JSESSIONID keeps working (the VM falls back to those two).
alter table linkedin_sessions add column jar_enc bytea;
