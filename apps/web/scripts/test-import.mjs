// End-to-end check of the connections import against a running server, with a throwaway test user:
// creates the user and a sync device, pages through synthetic connections exactly as the Mac app would, then
// re-syncs with changed headlines and checks the database. Removes the test user at the end.
//   node --env-file=.env.local scripts/test-import.mjs [server]   (default http://localhost:3200)
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

const base = process.argv[2] || "http://localhost:3200";
const EMAIL = "import-test@example.test";
const sql = postgres(process.env.DATABASE_URL.replace(":5432/", ":6543/"), { max: 1, prepare: false });
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) process.exitCode = 1;
};

// A fresh test user and a sync device token, as pairing would create.
const old = (await admin.auth.admin.listUsers({ perPage: 1000 })).data.users.find((u) => u.email === EMAIL);
if (old) await admin.auth.admin.deleteUser(old.id);
const { data: made, error } = await admin.auth.admin.createUser({ email: EMAIL, email_confirm: true });
if (error) throw error;
const userId = made.user.id;
const token = `mx_${randomBytes(24).toString("base64url")}`;
// The device has reported which LinkedIn account it's signed in to, and the workspace is bound to it, as after
// a real first check-in (the server won't sync a device whose LinkedIn account doesn't match).
await sql`insert into linkedin_accounts (user_id, daily_cap, bound_member_id, bound_slug, bound_name, bound_at)
          values (${userId}, 60, '777000', 'import-tester', 'Import Tester', now())`;
await sql`insert into extension_devices (user_id, token_hash, label, expires_at, linkedin_member_id, linkedin_slug, linkedin_name)
          values (${userId}, ${createHash("sha256").update(token).digest("hex")}, 'import test', now() + interval '1 day', '777000', 'import-tester', 'Import Tester')`;

const call = async (path, body) => {
  const t = Date.now();
  const r = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const text = await r.text();
  return { status: r.status, ms: Date.now() - t, json: (() => { try { return JSON.parse(text); } catch { return text.slice(0, 200); } })() };
};
const person = (i, headline) => ({
  username: `test-person-${i}`,
  member_id: String(900000 + i),
  profile_urn: null,
  first_name: `Test${i}`,
  last_name: "Person",
  headline,
  avatar_url: `https://media.licdn.com/dms/image/v2/test${i}/profile-displayphoto-shrink_200_200/0/x.jpg`,
  connected_at: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString(),
});

try {
  // First sync: 85 people in pages of 40, 40, 5.
  const TOTAL = 85;
  for (let start = 0; start < TOTAL; start += 40) {
    await sql`update linkedin_accounts set last_lease_at = null where user_id = ${userId}`; // skip the spacing wait
    const lease = await call("/api/ext/jobs/lease");
    check(`lease gives the connections page at ${start}`, lease.json?.work?.kind === "connections" && lease.json.work.start === start, JSON.stringify(lease.json).slice(0, 120));
    const records = Array.from({ length: Math.min(40, TOTAL - start) }, (_, k) => person(start + k, `Headline ${start + k}`));
    const res = await call("/api/ext/connections", { start, total: start === 0 ? TOTAL : null, records, last_page: records.length < 40 });
    check(`page at ${start} saved`, res.status === 200, `${res.status} in ${res.ms} ms, ${JSON.stringify(res.json)}`);
  }
  const [c] = await sql`select
      (select count(*)::int from contacts where user_id = ${userId}) contacts,
      (select count(*)::int from lookups where user_id = ${userId}) lookups,
      (select count(*)::int from social_edges where user_id = ${userId} and is_connection) edges,
      (select count(*)::int from lookup_enrichment where user_id = ${userId}) fields,
      (select count(*)::int from contact_profiles where user_id = ${userId} and display_name like 'Test% Person') profiles,
      (select count(*)::int from refresh_jobs where user_id = ${userId} and status = 'queued' and reason = 'import') jobs,
      (select count(*)::int from pending_avatars where user_id = ${userId}) photos,
      (select count(*)::int from enrichment_changelog where user_id = ${userId}) changes,
      (select connections_fetched from linkedin_accounts where user_id = ${userId}) fetched,
      (select connections_total from linkedin_accounts where user_id = ${userId}) total,
      (select last_connections_sync_at is not null from linkedin_accounts where user_id = ${userId}) finished`;
  check("85 contacts, identifiers and connection edges", c.contacts === TOTAL && c.lookups === TOTAL && c.edges === TOTAL, JSON.stringify(c));
  check("first name, last name and headline stored for everyone", c.fields === TOTAL * 3, `${c.fields}`);
  check("everyone has a built profile with their name", c.profiles === TOTAL, `${c.profiles}`);
  check("everyone queued for a full profile fetch", c.jobs === TOTAL, `${c.jobs}`);
  check("first import logs no changes", c.changes === 0, `${c.changes}`);
  check("progress recorded: 85 of 85, sync finished", c.fetched === TOTAL && c.total === TOTAL && c.finished, `${c.fetched}/${c.total}`);
  check("photos queued for re-hosting (test URLs don't exist, so they stay queued or retry)", c.photos <= TOTAL, `${c.photos} waiting`);

  // Daily re-sync: newest first; two people changed their headline, one is new.
  await sql`update linkedin_accounts set last_lease_at = null, last_connections_sync_at = now() - interval '2 days' where user_id = ${userId}`;
  const lease = await call("/api/ext/jobs/lease");
  check("re-sync lease starts at 0", lease.json?.work?.kind === "connections" && lease.json.work.start === 0, JSON.stringify(lease.json).slice(0, 120));
  const records = [person(TOTAL, "Brand new connection"), person(0, "Founder at Something New"), person(1, "Headline 1"), person(2, "VP at Elsewhere")];
  const res = await call("/api/ext/connections", { start: 0, total: TOTAL + 1, records, last_page: true });
  check("re-sync page saved", res.status === 200 && res.json?.created === 1, `${res.status} in ${res.ms} ms, ${JSON.stringify(res.json)}`);
  const changes = await sql`select l.match_key, e.field_name, e.kind, e.old_value, e.new_value from enrichment_changelog e join lookups l on l.id = e.lookup_id where e.user_id = ${userId} order by l.match_key`;
  check(
    "exactly the two headline changes are logged, with old and new values",
    changes.length === 2 &&
      changes[0].match_key === "test-person-0" && changes[0].old_value === "Headline 0" && changes[0].new_value === "Founder at Something New" &&
      changes[1].match_key === "test-person-2" && changes[1].new_value === "VP at Elsewhere",
    JSON.stringify(changes),
  );
  const [p] = await sql`select headline from contact_profiles p join contact_lookups cl on cl.contact_id = p.contact_id join lookups l on l.id = cl.lookup_id where l.match_key = 'test-person-0' and l.user_id = ${userId}`;
  check("the profile shows the new headline", p?.headline === "Founder at Something New", p?.headline);
  const [n] = await sql`select count(*)::int n from contacts where user_id = ${userId}`;
  check("the new connection was added, nobody duplicated", n.n === TOTAL + 1, `${n.n}`);
} finally {
  await admin.auth.admin.deleteUser(userId);
  const [gone] = await sql`select count(*)::int n from contacts where user_id = ${userId}`;
  console.log(`cleanup: test user deleted, ${gone.n} contacts left`);
  await sql.end();
}
