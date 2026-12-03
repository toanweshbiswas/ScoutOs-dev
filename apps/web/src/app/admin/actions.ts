"use server";

import { revalidatePath } from "next/cache";
import { audit, deleteUser, requireAdmin, signOutEverywhere, signupMode, userById, isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { retryNow, setDailyCap, setUserPaused } from "@/lib/linkedin";

// Every action re-checks that the caller is an admin (server actions are reachable by anyone who has the id)
// and writes to the activity log.

export type AdminResult = { ok?: string; error?: string; emails?: string; note?: string } | undefined;

const emailOk = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

export async function addToAccessList(_: AdminResult, form: FormData): Promise<AdminResult> {
  const admin = await requireAdmin();
  const emails = String(form.get("emails") ?? "")
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const note = String(form.get("note") ?? "").trim().slice(0, 200) || null;
  const bad = emails.filter((e) => !emailOk(e));
  // On an error the form shows what was typed again (React clears a form after it submits).
  const again = { emails: String(form.get("emails") ?? ""), note: note ?? "" };
  if (!emails.length) return { error: "Enter at least one email.", ...again };
  if (bad.length) return { error: `Not an email: ${bad.slice(0, 3).join(", ")}`, ...again };
  const d = await db();
  for (const e of emails) {
    await d.query("insert into access_list (email, note, added_by) values ($1, $2, $3) on conflict (email) do update set note = coalesce(excluded.note, access_list.note)", [e, note, admin.userId]);
    await audit(d, admin, "access.add", e, note ? { note } : undefined);
  }
  revalidatePath("/admin");
  return { ok: emails.length === 1 ? `${emails[0]} can now sign up.` : `${emails.length} emails can now sign up.` };
}

export async function setUserCap(id: string, cap: number): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  const u = await userById(d, id);
  if (!u) return { error: "User not found." };
  const n = Math.max(1, Math.min(500, Math.round(cap)));
  await setDailyCap(id, n);
  await audit(d, admin, "user.set_cap", u.email ?? null, { cap: n });
  revalidatePath("/admin");
  return { ok: `Daily cap set to ${n}.` };
}

// Global VM kill switch (runtime, no redeploy): the VM runner reads this from app_settings each poll.
export async function setVmSync(on: boolean): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  await d.query(
    "insert into app_settings (key, value, updated_at) values ('vm_sync_enabled', $1::jsonb, now()) on conflict (key) do update set value = excluded.value, updated_at = now()",
    [JSON.stringify(on)],
  );
  await audit(d, admin, on ? "vm.on" : "vm.off", null);
  revalidatePath("/admin");
  return { ok: on ? "VM sync enabled." : "VM sync disabled — Mac-only." };
}

export async function pauseUser(id: string, on: boolean): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  const u = await userById(d, id);
  if (!u) return { error: "User not found." };
  await setUserPaused(id, on);
  await audit(d, admin, on ? "user.pause" : "user.resume", u.email ?? null);
  revalidatePath("/admin");
  return { ok: on ? "Sync paused." : "Sync resumed." };
}

export async function retryUser(id: string): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  const u = await userById(d, id);
  if (!u) return { error: "User not found." };
  await retryNow(id);
  await audit(d, admin, "user.retry", u.email ?? null);
  revalidatePath("/admin");
  return { ok: "Pause lifted — syncing again." };
}

export async function removeFromAccessList(email: string) {
  const admin = await requireAdmin();
  const d = await db();
  await d.query("delete from access_list where email = $1", [email.toLowerCase()]);
  await audit(d, admin, "access.remove", email.toLowerCase());
  revalidatePath("/admin");
}

// Switching to invite-only keeps everyone who already has an account: their emails go on the list first.
export async function setSignupMode(mode: "open" | "invite") {
  const admin = await requireAdmin();
  const d = await db();
  if ((await signupMode(d)) === mode) return;
  if (mode === "invite") {
    await d.query(
      `insert into access_list (email, note, added_by)
       select lower(email), 'had an account when sign-up became invite-only', $1 from auth.users where email is not null
       on conflict (email) do nothing`,
      [admin.userId],
    );
  }
  await d.query("update app_settings set value = $1::jsonb, updated_at = now() where key = 'signup_mode'", [JSON.stringify(mode)]);
  await audit(d, admin, mode === "invite" ? "signup.invite_only" : "signup.open", null);
  revalidatePath("/admin");
}

export async function suspendUser(userId: string, reason: string): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  const u = await userById(d, userId);
  if (!u) return { error: "No such user." };
  if (isAdminEmail(u.email)) return { error: "Admins can't be suspended here. Remove them from ADMIN_EMAILS first." };
  await d.query(
    `insert into user_status (user_id, suspended_at, suspended_reason, suspended_by) values ($1, now(), $2, $3)
     on conflict (user_id) do update set suspended_at = now(), suspended_reason = excluded.suspended_reason, suspended_by = excluded.suspended_by`,
    [userId, reason.trim().slice(0, 200) || null, admin.userId],
  );
  await signOutEverywhere(d, userId);
  await audit(d, admin, "user.suspend", u.email, reason.trim() ? { reason: reason.trim() } : undefined);
  revalidatePath("/admin");
  return { ok: `${u.email} is suspended.` };
}

export async function unsuspendUser(userId: string): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  const u = await userById(d, userId);
  if (!u) return { error: "No such user." };
  await d.query("update user_status set suspended_at = null, suspended_reason = null where user_id = $1", [userId]);
  await audit(d, admin, "user.unsuspend", u.email);
  revalidatePath("/admin");
  return { ok: `${u.email} can sign in again.` };
}

export async function signOutUser(userId: string): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  const u = await userById(d, userId);
  if (!u) return { error: "No such user." };
  await signOutEverywhere(d, userId);
  await audit(d, admin, "user.sign_out", u.email);
  revalidatePath("/admin");
  return { ok: `${u.email} is signed out everywhere. Their sync pairs again when they next sign in.` };
}

// The caller types the email to confirm, so a slip can't delete the wrong account.
export async function deleteUserAction(userId: string, confirmEmail: string): Promise<AdminResult> {
  const admin = await requireAdmin();
  const d = await db();
  const u = await userById(d, userId);
  if (!u) return { error: "No such user." };
  if (u.id === admin.userId) return { error: "You can't delete your own account here." };
  if (isAdminEmail(u.email)) return { error: "Admins can't be deleted here. Remove them from ADMIN_EMAILS first." };
  if ((u.email ?? "").toLowerCase() !== confirmEmail.trim().toLowerCase()) return { error: "The email you typed doesn't match." };
  await audit(d, admin, "user.delete", u.email);
  await deleteUser(d, userId);
  await d.query("delete from access_list where email = $1", [(u.email ?? "").toLowerCase()]);
  revalidatePath("/admin");
  return { ok: `${u.email} and all their data are deleted.` };
}
