import { notFound } from "next/navigation";
import { cache } from "react";
import { createClient } from "@supabase/supabase-js";
import { currentUser } from "./auth";
import { AVATAR_BUCKET } from "./avatars";
import { db, one, type Db } from "./db";
import { env } from "./env";
import { bustReadCache } from "./memo";
import { powerSyncConfigured } from "./powersync";
import { cookieCryptoConfigured } from "./session-crypto";
import { settings } from "./settings";

// The admin panel (/admin): users, sign-up access and an activity log. Admins are the signed-in accounts whose
// email is in ADMIN_EMAILS; to everyone else /admin doesn't exist (404).

const adminEmails = () =>
  (env().ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export const isAdminEmail = (email: string | null | undefined) => Boolean(email && adminEmails().includes(email.toLowerCase()));

export const requireAdmin = cache(async (): Promise<{ userId: string; email: string }> => {
  const { userId } = await currentUser();
  const me = await one<{ email: string | null }>(await db(), "select email from auth.users where id = $1", [userId]);
  if (!me?.email || !isAdminEmail(me.email)) notFound();
  return { userId, email: me.email.toLowerCase() };
});

export async function audit(d: Db, admin: { userId: string; email: string }, action: string, targetEmail: string | null, detail?: object) {
  await d.query("insert into admin_audit (admin_id, admin_email, action, target_email, detail) values ($1, $2, $3, $4, $5::jsonb)", [
    admin.userId,
    admin.email,
    action,
    targetEmail,
    detail ? JSON.stringify(detail) : null,
  ]);
}

// ───────────── sign-up access ─────────────

export type SignupMode = "open" | "invite";

export async function signupMode(d?: Db): Promise<SignupMode> {
  const row = await one<{ value: unknown }>(d ?? (await db()), "select value from app_settings where key = 'signup_mode'");
  return row?.value === "invite" ? "invite" : "open";
}

// May this person sign in? Admins always; suspended accounts never; in invite-only mode only listed emails;
// and ALLOWED_EMAILS (if set) still limits everyone who isn't an admin.
export async function signInAllowed(userId: string, email: string): Promise<"ok" | "suspended" | "not_allowed"> {
  if (isAdminEmail(email)) return "ok";
  const d = await db();
  if (await one(d, "select 1 from user_status where user_id = $1 and suspended_at is not null", [userId])) return "suspended";
  const list = env().ALLOWED_EMAILS?.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list?.length && !list.some((a) => (a.startsWith("@") ? email.endsWith(a) : email === a))) return "not_allowed";
  if ((await signupMode(d)) === "invite" && !(await one(d, "select 1 from access_list where email = $1", [email]))) return "not_allowed";
  return "ok";
}

// The social networks SapienOs can connect. Only LinkedIn syncs today; add others here as they're built.
export const SOCIALS = ["LinkedIn"] as const;

// Which of SOCIALS this user has connected.
export const connectedSocials = (u: { linkedInHandle: string | null }) => (u.linkedInHandle ? ["LinkedIn"] : []);

// ───────────── overview ─────────────

export interface Overview {
  users: number;
  newThisWeek: number;
  activeThisWeek: number;
  linkedIn: number;
  suspended: number;
  contacts: number;
  profilesSynced: number;
  storageMb: number | null;
}

export async function loadOverview(): Promise<Overview> {
  const d = await db();
  const row = (await one<Omit<Overview, "storageMb">>(
    d,
    `select (select count(*)::int from auth.users) as users,
            (select count(*)::int from auth.users where created_at > now() - interval '7 days') as "newThisWeek",
            (select count(distinct user_id)::int from user_sessions where last_seen_at > now() - interval '7 days'
                or created_at > now() - interval '7 days') as "activeThisWeek",
            (select count(*)::int from linkedin_accounts where bound_slug is not null) as "linkedIn",
            (select count(*)::int from user_status where suspended_at is not null) as suspended,
            (select count(*)::int from contacts where merged_into_id is null) as contacts,
            (select count(*)::int from contact_profiles p join contacts c on c.id = p.contact_id
              where p.linkedin_fetched_at is not null and c.archived_at is null and c.merged_into_id is null) as "profilesSynced"`,
  ))!;
  // Supabase Storage keeps file sizes in storage.objects; there's no such schema on the embedded database.
  const storage = await one<{ mb: number }>(
    d,
    `select coalesce(sum((metadata->>'size')::bigint), 0) / 1048576.0 as mb from storage.objects where bucket_id = $1`,
    [AVATAR_BUCKET],
  ).catch(() => null);
  return { ...row, storageMb: storage ? Number(storage.mb) : null };
}

// ───────────── users ─────────────

export interface AdminUser {
  id: string;
  email: string | null;
  name: string | null;
  provider: string | null;
  createdAt: Date;
  lastSignInAt: Date | null;
  lastSeenAt: Date | null;
  contacts: number;
  linkedInName: string | null;
  linkedInHandle: string | null;
  linkedInStatus: string | null;
  // LinkedIn connections imported, of how many LinkedIn reported (null until the first import starts).
  connectionsImported: number;
  connectionsTotal: number | null;
  // Full profiles fetched, of everyone in their network (as the app's own sync screen counts them).
  profilesSynced: number;
  profilesTotal: number;
  profilesToday: number; // full profiles fetched today (shared Mac + VM cap)
  dailyCap: number; // the account's daily full-profile cap (admin can change it)
  mode: "app" | "vm" | "idle"; // where it's syncing right now: the Mac app, the VM, or nothing
  devices: number;
  sessions: number;
  suspendedAt: Date | null;
  suspendedReason: string | null;
  admin: boolean;
  // Sync problems worth an admin's attention ("bad" first), and photos still being re-hosted.
  issues: { level: "bad" | "warn"; text: string }[];
  photosWaiting: number;
}

export async function loadUsers(q: string): Promise<AdminUser[]> {
  const term = q.trim().toLowerCase();
  const rows = await (await db()).query<
    Omit<AdminUser, "admin" | "profilesTotal" | "issues"> & {
      activeContacts: number;
      syncStartedAt: Date | null;
      lastPageAt: Date | null;
      pagesToday: number;
      pausedUntil: Date | null;
      deviceSeenAt: Date | null;
    }
  >(
    `select u.id, u.email,
            coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name') as name,
            u.raw_app_meta_data->>'provider' as provider,
            u.created_at as "createdAt", u.last_sign_in_at as "lastSignInAt",
            s.last_seen as "lastSeenAt", coalesce(s.active, 0)::int as sessions,
            (select count(*)::int from contacts c where c.user_id = u.id and c.merged_into_id is null) as contacts,
            la.bound_name as "linkedInName", la.bound_slug as "linkedInHandle", la.status as "linkedInStatus",
            coalesce(la.connections_fetched, 0)::int as "connectionsImported", la.connections_total as "connectionsTotal",
            (select count(*)::int from contact_profiles p join contacts c on c.id = p.contact_id
              where p.user_id = u.id and p.linkedin_fetched_at is not null and c.archived_at is null and c.merged_into_id is null) as "profilesSynced",
            (select count(*)::int from contacts c where c.user_id = u.id and c.archived_at is null) as "activeContacts",
            (select count(*)::int from extension_devices e where e.user_id = u.id and e.revoked_at is null and e.expires_at > now()) as devices,
            case when la.cap_day >= current_date - 1 then coalesce(la.profiles_fetched_today, 0) else 0 end as "profilesToday",
            coalesce(la.daily_cap, 500)::int as "dailyCap",
            (select case
                when bool_or(e.kind = 'vm'  and e.last_seen_at > now() - interval '120 seconds') then 'vm'
                when bool_or(e.kind <> 'vm' and e.last_seen_at > now() - interval '120 seconds') then 'app'
                else 'idle' end
               from extension_devices e where e.user_id = u.id and e.revoked_at is null) as mode,
            st.suspended_at as "suspendedAt", st.suspended_reason as "suspendedReason",
            la.connections_sync_started_at as "syncStartedAt", la.last_connections_page_at as "lastPageAt",
            case when la.cap_day >= current_date - 1 then la.connections_pages_today else 0 end as "pagesToday",
            la.paused_until as "pausedUntil",
            (select max(e.last_seen_at) from extension_devices e where e.user_id = u.id and e.revoked_at is null) as "deviceSeenAt",
            (select count(*)::int from pending_avatars pa where pa.user_id = u.id) as "photosWaiting"
       from auth.users u
       left join lateral (select max(coalesce(last_seen_at, created_at)) as last_seen,
                                 count(*) filter (where revoked_at is null and expires_at > now()) as active
                            from user_sessions where user_id = u.id) s on true
       left join linkedin_accounts la on la.user_id = u.id
       left join user_status st on st.user_id = u.id
      where $1 = '' or lower(u.email) like '%' || $1 || '%'
         or lower(coalesce(u.raw_user_meta_data->>'full_name', '')) like '%' || $1 || '%'
         or lower(coalesce(la.bound_name, '')) like '%' || $1 || '%'
      order by coalesce(s.last_seen, u.created_at) desc
      limit 500`,
    [term],
  );
  const users = rows.map(({ activeContacts, syncStartedAt, lastPageAt, pagesToday, pausedUntil, deviceSeenAt, ...r }) => ({
    ...r,
    // Connections not imported yet still need a full profile each, so they count toward the total.
    profilesTotal: Math.max(activeContacts, r.connectionsTotal ?? 0, r.profilesSynced),
    admin: isAdminEmail(r.email),
    issues: syncIssues({ status: r.linkedInStatus, devices: r.devices, syncStartedAt, lastPageAt, pagesToday, pausedUntil, deviceSeenAt }),
  }));
  // People who need attention first.
  const rank = (u: AdminUser) => (u.issues.some((i) => i.level === "bad") ? 0 : u.issues.length ? 1 : 2);
  return users.sort((a, b) => rank(a) - rank(b));
}

// Who is syncing right now and where: the Mac app (home IP) or the VM (datacenter IP). Every ext-API call bumps
// extension_devices.last_seen_at; a device counts as "live" if it checked in within LIVE_SECONDS. A user can show
// under both briefly during a handoff. The Mac app checks in ~every 60s and the VM ~every 30s, so this is as live
// as the check-ins themselves.
const LIVE_SECONDS = 120;
export interface LiveRow {
  userId: string;
  email: string | null;
  name: string | null;
  app: boolean;
  vm: boolean;
  appSeconds: number | null;
  vmSeconds: number | null;
}
export async function liveActivity(): Promise<LiveRow[]> {
  return (await db()).query<LiveRow>(
    `select u.id as "userId", u.email,
            coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name') as name,
            coalesce(bool_or(e.kind <> 'vm'), false) as app,
            coalesce(bool_or(e.kind = 'vm'), false) as vm,
            extract(epoch from (now() - max(e.last_seen_at) filter (where e.kind <> 'vm')))::int as "appSeconds",
            extract(epoch from (now() - max(e.last_seen_at) filter (where e.kind = 'vm')))::int as "vmSeconds"
       from auth.users u
       join extension_devices e on e.user_id = u.id and e.revoked_at is null
            and e.last_seen_at > now() - ($1 || ' seconds')::interval
      group by u.id, u.email, u.raw_user_meta_data
      order by max(e.last_seen_at) desc
      limit 200`,
    [String(LIVE_SECONDS)],
  );
}

// A cheap count for the header stat, so switching tabs doesn't run the full loadUsers() scan every time.
// Approximates syncIssues: signed out of LinkedIn, paused, or a stuck connections import.
export async function attentionCount(): Promise<number> {
  const r = await one<{ n: number }>(
    await db(),
    `select count(*)::int as n from linkedin_accounts la
      where la.status = 'needs_auth'
         or (la.paused_until is not null and la.paused_until > now())
         or (la.connections_sync_started_at is not null
             and coalesce(la.last_connections_page_at, la.connections_sync_started_at) < now() - interval '1 hour'
             and (case when la.cap_day >= current_date - 1 then la.connections_pages_today else 0 end) >= 3)`,
  );
  return r?.n ?? 0;
}

// ───────────── sync & safety ─────────────

// The runtime VM kill switch, stored in app_settings so admins can flip it without a redeploy. null = not set
// (the VM runner then falls back to its VM_SYNC_ENABLED env var).
export async function vmSyncEnabled(d?: Db): Promise<boolean | null> {
  const row = await one<{ value: unknown }>(d ?? (await db()), "select value from app_settings where key = 'vm_sync_enabled'");
  if (!row || row.value === null || row.value === undefined) return null;
  return row.value === true || row.value === "true" || row.value === 1 || row.value === "1";
}

export interface SyncRow {
  userId: string;
  email: string | null;
  dailyCap: number;
  profilesToday: number;
  status: string | null;
  userPaused: boolean;
  pausedUntil: Date | null;
  rateLimits: number;
  vmStoodDownUntil: Date | null;
  lastLeaseAt: Date | null;
  appSeenAt: Date | null;
  vmSeenAt: Date | null;
  cookieAt: Date | null;
  mode: "app" | "vm" | "idle";
}

export async function loadSync(): Promise<SyncRow[]> {
  const rows = await (await db()).query<Omit<SyncRow, "mode">>(
    `select u.id as "userId", u.email,
            coalesce(la.daily_cap, 500)::int as "dailyCap",
            case when la.cap_day >= current_date - 1 then coalesce(la.profiles_fetched_today, 0) else 0 end as "profilesToday",
            la.status, coalesce(la.user_paused, false) as "userPaused", la.paused_until as "pausedUntil",
            coalesce(la.consecutive_rate_limits, 0)::int as "rateLimits", la.vm_stood_down_until as "vmStoodDownUntil",
            la.last_lease_at as "lastLeaseAt",
            (select max(e.last_seen_at) from extension_devices e where e.user_id = u.id and e.revoked_at is null and e.kind <> 'vm') as "appSeenAt",
            (select max(e.last_seen_at) from extension_devices e where e.user_id = u.id and e.revoked_at is null and e.kind = 'vm') as "vmSeenAt",
            (select ls.updated_at from linkedin_sessions ls where ls.user_id = u.id) as "cookieAt"
       from auth.users u join linkedin_accounts la on la.user_id = u.id
      order by (la.status = 'needs_auth') desc, (la.paused_until > now()) desc nulls last, la.last_lease_at desc nulls last
      limit 500`,
  );
  const live = (d: Date | null) => d != null && Date.now() - new Date(d).getTime() < 120_000;
  return rows.map((r) => ({ ...r, mode: live(r.vmSeenAt) ? "vm" : live(r.appSeenAt) ? "app" : "idle" }));
}

export interface SystemHealth {
  dbOk: boolean;
  powerSync: boolean;
  cookieCrypto: boolean;
  vmSyncOn: boolean;
  vmSyncSource: "admin" | "env";
  vmMaxSpacingS: number;
  defaultCap: number;
  maxCap: number;
  cookiesStored: number;
  vmDevices: number;
  vmLastSeenAt: Date | null;
  appLastSeenAt: Date | null;
}

export async function loadSystem(): Promise<SystemHealth> {
  const d = await db();
  const r = (await one<{ cookies: number; vmDevices: number; vmSeen: Date | null; appSeen: Date | null }>(
    d,
    `select (select count(*)::int from linkedin_sessions) as cookies,
            (select count(*)::int from extension_devices where kind = 'vm' and revoked_at is null) as "vmDevices",
            (select max(last_seen_at) from extension_devices where kind = 'vm' and revoked_at is null) as "vmSeen",
            (select max(last_seen_at) from extension_devices where kind <> 'vm' and revoked_at is null) as "appSeen"`,
  ))!;
  const flag = await vmSyncEnabled(d);
  const s = settings();
  return {
    dbOk: true,
    powerSync: powerSyncConfigured(),
    cookieCrypto: cookieCryptoConfigured(),
    vmSyncOn: flag ?? s.VM_SYNC_ENABLED === 1,
    vmSyncSource: flag === null ? "env" : "admin",
    vmMaxSpacingS: Math.round(s.LINKEDIN_VM_SPACING_MS / 1000),
    defaultCap: s.LINKEDIN_DEFAULT_DAILY_CAP,
    maxCap: s.LINKEDIN_MAX_DAILY_CAP,
    cookiesStored: r.cookies,
    vmDevices: r.vmDevices,
    vmLastSeenAt: r.vmSeen,
    appLastSeenAt: r.appSeen,
  };
}

const hoursSince = (d: Date) => Math.floor((Date.now() - d.getTime()) / 3_600_000);

// What's wrong with a user's sync, from their LinkedIn account and devices.
export function syncIssues(a: {
  status: string | null;
  devices: number;
  syncStartedAt: Date | null;
  lastPageAt: Date | null;
  pagesToday: number;
  pausedUntil: Date | null;
  deviceSeenAt: Date | null;
}): AdminUser["issues"] {
  const out: AdminUser["issues"] = [];
  // Pages keep being asked for but none saves: the import can't finish (the case that hid Aakash's sync).
  const since = a.lastPageAt ?? a.syncStartedAt;
  if (a.syncStartedAt && since && hoursSince(since) >= 1 && a.pagesToday >= 3) {
    out.push({ level: "bad", text: `Connections import stuck: ${a.pagesToday} attempts today, nothing saved for ${hoursSince(since)}h` });
  }
  if (a.status === "needs_auth") out.push({ level: "warn", text: "Signed out of LinkedIn in their app" });
  if (a.pausedUntil && a.pausedUntil.getTime() > Date.now()) {
    out.push({ level: "warn", text: `LinkedIn asked to slow down; paused for ${Math.max(1, Math.ceil((a.pausedUntil.getTime() - Date.now()) / 3_600_000))}h more` });
  }
  if (a.devices && a.deviceSeenAt && hoursSince(a.deviceSeenAt) >= 48) {
    out.push({ level: "warn", text: `Sync app hasn't checked in for ${Math.floor(hoursSince(a.deviceSeenAt) / 24)} days` });
  }
  return out;
}

export async function userById(d: Db, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return (await one<{ id: string; email: string | null }>(d, "select id, email from auth.users where id = $1", [id])) ?? null;
}

// Ends every session and unpairs every sync device (Mac app, extension) for a user.
export async function signOutEverywhere(d: Db, userId: string) {
  await d.query("update user_sessions set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]);
  await d.query("update extension_devices set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]);
}

// Deletes the account and, through the foreign keys, everything it owns. Photos in Storage that no other
// account uses go too.
export async function deleteUser(d: Db, userId: string) {
  const files = (
    await d.query<{ storage_path: string }>(
      `select distinct a.storage_path from avatars a
        where a.user_id = $1 and not exists (select 1 from avatars b where b.storage_path = a.storage_path and b.user_id <> $1)`,
      [userId],
    )
  ).map((r) => r.storage_path);
  const e = env();
  if (e.SUPABASE_URL && e.SUPABASE_SECRET_KEY) {
    const admin = createClient(e.SUPABASE_URL, e.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) throw new Error(`delete user: ${error.message}`);
    for (let i = 0; i < files.length; i += 500) await admin.storage.from(AVATAR_BUCKET).remove(files.slice(i, i + 500));
  } else {
    await d.query("delete from auth.users where id = $1", [userId]);
  }
  bustReadCache();
}

// ───────────── activity ─────────────

export interface AuditRow {
  id: string;
  adminEmail: string | null;
  action: string;
  targetEmail: string | null;
  detail: Record<string, unknown> | null;
  at: Date;
}

export async function loadAudit(limit = 50): Promise<AuditRow[]> {
  return (await db()).query<AuditRow>(
    `select id::text, admin_email as "adminEmail", action, target_email as "targetEmail", detail, at
       from admin_audit order by at desc limit $1`,
    [limit],
  );
}

export async function loadAccessList() {
  return (await db()).query<{ email: string; note: string | null; createdAt: Date; joined: boolean }>(
    `select a.email, a.note, a.created_at as "createdAt",
            exists (select 1 from auth.users u where lower(u.email) = a.email) as joined
       from access_list a order by a.created_at desc`,
  );
}
