"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { FieldName } from "@mesh/core";
import { SESSION_COOKIE, createExtensionToken, currentUser, endAllSessions, endSession, extensionDeviceHealthy, issueSessionToken, type ExtensionCredentials } from "@/lib/auth";
import { addContactFromLinkedIn, prioritizeIfPending, requestRefresh, revokeDevice, setOverride } from "@/lib/contacts";
import { db, one } from "@/lib/db";
import { requestConnectionsSync, retryNow, setAutoRefresh, setDailyCap, setUserPaused, switchLinkedInAccount } from "@/lib/linkedin";
import { addNote, deleteNote, setDone, setKeepInTouch, setReminder, setStarred } from "@/lib/people";
import { devAuth, env } from "@/lib/env";
import { HttpError } from "@/lib/http";
import { bustReadCache } from "@/lib/memo";
import {
  createGroup, deleteGroup, ignoreDuplicate, markReconnected, mergeContacts, savePrefs, setArchived, setGroupMembers, setRelated,
  updateGroup, type GroupColor, type Prefs,
} from "@/lib/crm";
import { ask, type AskAnswer } from "@/lib/ask";
import { loadPeople, searchPeople, type PersonRef } from "@/lib/feed";

export type FormState = { error?: string } | undefined;

const message = (e: unknown) => (e instanceof HttpError ? e.message : "Something went wrong. Try again.");

// Local development only. Production signs in with Supabase Auth.
export async function devLogin(_: FormState, form: FormData): Promise<FormState> {
  if (!devAuth()) return { error: "Use Continue with Google." };
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "Enter a valid email." };
  const d = await db();
  const user =
    (await one<{ id: string }>(d, "select id from auth.users where email = $1", [email])) ??
    (await one<{ id: string }>(d, "insert into auth.users (email) values ($1) returning id", [email]))!;
  (await cookies()).set(SESSION_COOKIE, await issueSessionToken(user.id), {
    httpOnly: true,
    sameSite: "lax",
    secure: env().APP_BASE_URL.startsWith("https://"),
    path: "/",
    maxAge: 30 * 24 * 3600,
  });
  redirect("/");
}

export async function logout() {
  await endSession();
  redirect("/login?signed_out=1");
}

// Settings → "Sign out everywhere": every browser and the Mac app.
export async function logoutEverywhere() {
  const { userId } = await currentUser();
  await endAllSessions(userId);
  redirect("/login?signed_out=1");
}

export async function addContact(_: FormState, form: FormData): Promise<FormState> {
  const { userId } = await currentUser();
  let id: string;
  try {
    id = await addContactFromLinkedIn(userId, String(form.get("url") ?? ""));
    bustReadCache();
  } catch (e) {
    return { error: message(e) };
  }
  redirect(`/people/${id}`);
}

// The Mac app opens people without asking the server for the page; this keeps "opening someone whose full
// profile hasn't been fetched moves them to the front of the queue".
export async function openedPerson(contactId: string) {
  const { userId } = await currentUser();
  if (/^[0-9a-f-]{36}$/.test(contactId)) await prioritizeIfPending(userId, contactId);
}

export async function refreshContact(contactId: string) {
  const { userId } = await currentUser();
  await requestRefresh(userId, contactId);
  bustReadCache();
  revalidatePath(`/people/${contactId}`);
}

export async function saveOverride(contactId: string, field: FieldName, _: FormState, form: FormData): Promise<FormState> {
  const { userId } = await currentUser();
  const clear = form.get("clear") === "1";
  try {
    await setOverride(userId, contactId, field, clear ? null : String(form.get("value") ?? ""));
  } catch (e) {
    return { error: message(e) };
  }
  bustReadCache();
  revalidatePath(`/people/${contactId}`);
}

type Client = "desktop" | "extension";
const LABEL: Record<Client, string> = { desktop: "Mac app", extension: "Chrome extension" };

export async function pairExtension(client: Client = "extension"): Promise<ExtensionCredentials> {
  const { userId } = await currentUser();
  return createExtensionToken(userId, LABEL[client] ?? LABEL.extension);
}

// Called automatically by every signed-in page that sees the extension. Returns nothing when the
// extension is already paired to this account with a healthy token, otherwise fresh credentials for it.
export async function ensureExtensionPaired(deviceId: string | null, client: Client = "extension"): Promise<ExtensionCredentials | null> {
  const { userId } = await currentUser();
  if (deviceId && (await extensionDeviceHealthy(userId, deviceId))) return null;
  return createExtensionToken(userId, LABEL[client] ?? LABEL.extension);
}

export async function revokeExtension(deviceId: string) {
  const { userId } = await currentUser();
  await revokeDevice(userId, deviceId);
  bustReadCache();
  revalidatePath("/runs");
}

export async function syncConnectionsNow() {
  const { userId } = await currentUser();
  await requestConnectionsSync(userId);
  bustReadCache();
  revalidatePath("/runs");
}

export async function toggleAutoRefresh(on: boolean) {
  const { userId } = await currentUser();
  await setAutoRefresh(userId, on);
  bustReadCache();
  revalidatePath("/runs");
}

// ───────────── SapienOs actions ─────────────

const touch = () => {
  bustReadCache();
  revalidatePath("/", "layout");
};

export async function starPerson(contactId: string, on: boolean) {
  const { userId } = await currentUser();
  await setStarred(userId, contactId, on);
  touch();
}

export async function keepInTouch(contactId: string, everyDays: number | null) {
  const { userId } = await currentUser();
  await setKeepInTouch(userId, contactId, everyDays);
  touch();
}

export async function remindIn(contactId: string, days: number | null) {
  const { userId } = await currentUser();
  await setReminder(userId, contactId, days);
  touch();
}

export async function saveNote(contactId: string, body: string, remindInDays: number | null): Promise<FormState> {
  const { userId } = await currentUser();
  try {
    await addNote(userId, contactId, body, remindInDays);
  } catch (e) {
    return { error: message(e) };
  }
  touch();
}

export async function removeNote(noteId: string) {
  const { userId } = await currentUser();
  await deleteNote(userId, noteId);
  touch();
}

export async function markDone(keys: string[], done: boolean) {
  const { userId } = await currentUser();
  await setDone(userId, keys, done);
  touch();
}

export async function pauseFetching(paused: boolean) {
  const { userId } = await currentUser();
  await setUserPaused(userId, paused);
  touch();
}

export async function syncNow() {
  const { userId } = await currentUser();
  await requestConnectionsSync(userId);
  touch();
}

export async function changeDailyCap(cap: number) {
  const { userId } = await currentUser();
  await setDailyCap(userId, cap);
  touch();
}

export async function switchLinkedIn(): Promise<{ removed: number }> {
  const { userId } = await currentUser();
  const r = await switchLinkedInAccount(userId);
  touch();
  return r;
}

export async function retryLinkedInNow() {
  const { userId } = await currentUser();
  await retryNow(userId);
  touch();
}

// ───────────── groups, related people, duplicates, archive, preferences, ask ─────────────

export async function newGroup() {
  const { userId } = await currentUser();
  const id = await createGroup(userId);
  touch();
  redirect(`/groups/${id}?edit=1`);
}

export async function editGroup(groupId: string, patch: { name?: string; color?: GroupColor; cadenceDays?: number | null }): Promise<FormState> {
  const { userId } = await currentUser();
  try {
    await updateGroup(userId, groupId, patch);
  } catch (e) {
    return { error: message(e) };
  }
  touch();
}

export async function removeGroup(groupId: string) {
  const { userId } = await currentUser();
  await deleteGroup(userId, groupId);
  touch();
  redirect("/people");
}

export async function groupMembers(groupId: string, contactIds: string[], add: boolean): Promise<FormState> {
  const { userId } = await currentUser();
  try {
    await setGroupMembers(userId, groupId, contactIds, add);
  } catch (e) {
    return { error: message(e) };
  }
  touch();
}

export async function relatePeople(contactId: string, otherId: string, on: boolean): Promise<FormState> {
  const { userId } = await currentUser();
  try {
    await setRelated(userId, contactId, otherId, on);
  } catch (e) {
    return { error: message(e) };
  }
  touch();
}

export async function archivePeople(contactIds: string[], archived: boolean) {
  const { userId } = await currentUser();
  await setArchived(userId, contactIds, archived);
  touch();
}

export async function mergeDuplicates(primaryId: string, otherIds: string[]): Promise<FormState> {
  const { userId } = await currentUser();
  try {
    await mergeContacts(userId, primaryId, otherIds);
  } catch (e) {
    return { error: message(e) };
  }
  touch();
}

export async function ignoreDuplicates(contactIds: string[]) {
  const { userId } = await currentUser();
  await ignoreDuplicate(userId, contactIds);
  touch();
}

export async function reconnectDone(keys: string[], contactIds: string[]) {
  const { userId } = await currentUser();
  await markReconnected(userId, contactIds);
  await setDone(userId, keys, true);
  touch();
}

export async function updatePrefs(p: Partial<Prefs>): Promise<FormState> {
  const { userId } = await currentUser();
  try {
    await savePrefs(userId, p);
  } catch (e) {
    return { error: message(e) };
  }
  touch();
}

// The people picker (add to a group, related people): best matches by name first.
export async function findPeople(q: string): Promise<PersonRef[]> {
  const { userId } = await currentUser();
  const all = await loadPeople(userId);
  const t = q.trim().toLowerCase();
  if (!t) return all.filter((p) => p.starred).slice(0, 8).map(({ id, name, avatarId }) => ({ id, name, avatarId }));
  const byName = all.filter((p) => p.name.toLowerCase().includes(t));
  const rest = byName.length >= 8 ? [] : searchPeople(all, t).filter((p) => !byName.includes(p));
  return [...byName, ...rest].slice(0, 8).map(({ id, name, avatarId }) => ({ id, name, avatarId }));
}

export async function askNetwork(question: string): Promise<AskAnswer | { error: string }> {
  const { userId } = await currentUser();
  if (!question.trim()) return { error: "Type a question first." };
  try {
    return await ask(userId, question);
  } catch {
    return { error: "Something went wrong. Try again." };
  }
}
