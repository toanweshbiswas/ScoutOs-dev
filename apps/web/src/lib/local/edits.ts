import type { PowerSyncDatabase, Transaction } from "@powersync/web";
import type { FormState } from "@/app/actions";
import { GROUP_COLORS, pickPeople, type GroupColor, type PersonRef } from "../people-model";
import { startOfDay } from "../zone";
import { loadPeopleLocal } from "./people";

// Edits in the Mac app, saved to the on-device copy first (offline-first stage 3, docs/powersync.md): the screens
// redraw from it at once, with or without internet, and PowerSync uploads each change when it can
// (app/api/powersync/upload, which applies it with the same checks as the website's own edits, keeping the newest
// change to each field). Each mirrors one server action in app/actions.ts and writes the same rows; each write
// records when it was made (_metadata), which is what "newest" means.

export interface LocalWriter {
  db: PowerSyncDatabase;
  userId: string;
  feedDays: number;
  navigate: (href: string) => void;
}

// Times as the copy stores them ("2026-10-21T05:16:53.931000Z"), so they sort with the synced ones.
const ts = (d = new Date()) => d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
const meta = () => JSON.stringify({ at: new Date().toISOString() });
const UUID = /^[0-9a-f-]{36}$/;
const FEED_KEY = /^(c:[0-9a-f-]{36}:[0-9T:-]{16}|n:\d{4}-\d{2}-\d{2})$/; // same as lib/people.ts

const write = <T>(w: LocalWriter, fn: (tx: Transaction) => Promise<T>) => w.db.writeTransaction(fn);

export async function starPerson(w: LocalWriter, contactId: string, on: boolean) {
  const now = ts();
  await write(w, (tx) =>
    tx.execute("update contacts set starred_at = case when ? then coalesce(starred_at, ?) end, updated_at = ?, _metadata = ? where id = ?", [on ? 1 : 0, now, now, meta(), contactId]),
  );
}

export async function keepInTouch(w: LocalWriter, contactId: string, everyDays: number | null) {
  const now = ts();
  await write(w, async (tx) => {
    if (!everyDays) return void (await tx.execute("delete from reconnect_cadences where id = ?", [contactId]));
    const has = await tx.getOptional("select 1 from reconnect_cadences where id = ?", [contactId]);
    if (has) await tx.execute("update reconnect_cadences set every_days = ?, updated_at = ?, _metadata = ? where id = ?", [everyDays, now, meta(), contactId]);
    else {
      await tx.execute(
        "insert into reconnect_cadences (id, contact_id, user_id, every_days, created_at, updated_at, _metadata) values (?, ?, ?, ?, ?, ?, ?)",
        [contactId, contactId, w.userId, everyDays, now, now, meta()],
      );
    }
  });
}

// One open reminder per person; setting a new one moves it. Due at the user's reminder time (Settings, 08:00
// unless changed) on that day, in this Mac's time zone, as the server does.
async function setReminder(tx: Transaction, w: LocalWriter, contactId: string, inDays: number | null) {
  const now = ts();
  await tx.execute("update reminders set done_at = ?, _metadata = ? where contact_id = ? and done_at is null", [now, meta(), contactId]);
  if (!inDays) return;
  const pref = await tx.getOptional<{ reminder_time: string | null }>("select reminder_time from user_prefs where id = ?", [w.userId]);
  const [h, m] = (pref?.reminder_time ?? "08:00").split(":").map(Number);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const day = startOfDay(tz, new Date(Date.now() + inDays * 86_400_000));
  const due = new Date(day.getTime() + (h * 60 + m) * 60_000);
  await tx.execute("insert into reminders (id, user_id, contact_id, due_at, created_at, _metadata) values (?, ?, ?, ?, ?, ?)", [
    crypto.randomUUID(),
    w.userId,
    contactId,
    ts(due),
    now,
    meta(),
  ]);
}

export async function remindIn(w: LocalWriter, contactId: string, days: number | null) {
  await write(w, (tx) => setReminder(tx, w, contactId, days));
}

export async function saveNote(w: LocalWriter, contactId: string, body: string, remindInDays: number | null): Promise<FormState> {
  const text = body.trim();
  if (!text) return { error: "Write something first." };
  if (text.length > 10_000) return { error: "Notes can be up to 10,000 characters." };
  const now = ts();
  await write(w, async (tx) => {
    await tx.execute("insert into contact_notes (id, user_id, contact_id, body, created_at, updated_at, _metadata) values (?, ?, ?, ?, ?, ?, ?)", [
      crypto.randomUUID(),
      w.userId,
      contactId,
      text,
      now,
      now,
      meta(),
    ]);
    if (remindInDays) await setReminder(tx, w, contactId, remindInDays);
  });
}

export async function removeNote(w: LocalWriter, noteId: string) {
  await write(w, (tx) => tx.execute("delete from contact_notes where id = ?", [noteId]));
}

export async function markDone(w: LocalWriter, keys: string[], done: boolean) {
  const valid = keys.filter((k) => FEED_KEY.test(k)).slice(0, 500);
  if (!valid.length) return;
  const now = ts();
  await write(w, async (tx) => {
    for (const k of valid) {
      if (done) await tx.execute("insert or ignore into feed_item_state (id, user_id, key, done_at, _metadata) values (?, ?, ?, ?, ?)", [k, w.userId, k, now, meta()]);
      else await tx.execute("delete from feed_item_state where id = ?", [k]);
    }
  });
}

// ───────────── groups, related people, duplicates, archive, preferences ─────────────

export async function newGroup(w: LocalWriter) {
  const id = crypto.randomUUID();
  const now = ts();
  await write(w, (tx) =>
    tx.execute("insert into contact_groups (id, user_id, name, color, created_at, updated_at, _metadata) values (?, ?, ?, ?, ?, ?, ?)", [id, w.userId, "New Group", "grey", now, now, meta()]),
  );
  w.navigate(`/groups/${id}?edit=1`);
}

export async function editGroup(w: LocalWriter, groupId: string, patch: { name?: string; color?: GroupColor; cadenceDays?: number | null }): Promise<FormState> {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.name !== undefined) {
    const name = patch.name.trim().slice(0, 80);
    if (!name) return { error: "Give the group a name." };
    sets.push("name = ?");
    args.push(name);
  }
  if (patch.color !== undefined) {
    if (!(patch.color in GROUP_COLORS)) return { error: "Something went wrong. Try again." };
    sets.push("color = ?");
    args.push(patch.color);
  }
  if (patch.cadenceDays !== undefined) {
    const d = patch.cadenceDays;
    if (d !== null && !(Number.isInteger(d) && d >= 1 && d <= 730)) return { error: "Something went wrong. Try again." };
    sets.push("cadence_days = ?");
    args.push(d);
  }
  if (!sets.length) return;
  const r = await write(w, (tx) => tx.execute(`update contact_groups set ${sets.join(", ")}, updated_at = ?, _metadata = ? where id = ?`, [...args, ts(), meta(), groupId]));
  if (!r.rowsAffected) return { error: "That group no longer exists." };
}

export async function removeGroup(w: LocalWriter, groupId: string) {
  // The server removes its members with it; so does the copy, so they don't linger until the next sync.
  await write(w, async (tx) => {
    await tx.execute("delete from contact_group_members where group_id = ?", [groupId]);
    await tx.execute("delete from contact_groups where id = ?", [groupId]);
  });
  w.navigate("/people");
}

export async function groupMembers(w: LocalWriter, groupId: string, contactIds: string[], add: boolean): Promise<FormState> {
  const ids = contactIds.filter((c) => UUID.test(c));
  const now = ts();
  await write(w, async (tx) => {
    for (const c of ids) {
      const id = `${groupId}:${c}`;
      if (add) {
        await tx.execute("insert or ignore into contact_group_members (id, group_id, contact_id, user_id, added_at, _metadata) values (?, ?, ?, ?, ?, ?)", [
          id,
          groupId,
          c,
          w.userId,
          now,
          meta(),
        ]);
      } else await tx.execute("delete from contact_group_members where id = ?", [id]);
    }
  });
  return undefined;
}

export async function relatePeople(w: LocalWriter, contactId: string, otherId: string, on: boolean): Promise<FormState> {
  if (contactId === otherId) return { error: "Pick someone else." };
  const [a, b] = [contactId, otherId].sort();
  const id = `${a}:${b}`;
  await write(w, (tx) =>
    on
      ? tx.execute("insert or ignore into contact_relations (id, user_id, a_id, b_id, created_at, _metadata) values (?, ?, ?, ?, ?, ?)", [id, w.userId, a, b, ts(), meta()])
      : tx.execute("delete from contact_relations where id = ?", [id]),
  );
}

export async function archivePeople(w: LocalWriter, contactIds: string[], archived: boolean) {
  const now = ts();
  await write(w, async (tx) => {
    for (const c of contactIds) {
      await tx.execute("update contacts set archived_at = ?, archived_reason = ?, updated_at = ?, _metadata = ? where id = ? and merged_into_id is null", [
        archived ? now : null,
        archived ? "user" : null,
        now,
        meta(),
        c,
      ]);
    }
  });
}

export async function ignoreDuplicates(w: LocalWriter, contactIds: string[]) {
  const key = [...contactIds].sort().join(",");
  await write(w, (tx) => tx.execute("insert or ignore into duplicate_ignores (id, user_id, key, created_at, _metadata) values (?, ?, ?, ?, ?)", [key, w.userId, key, ts(), meta()]));
}

export async function reconnectDone(w: LocalWriter, keys: string[], contactIds: string[]) {
  const now = ts();
  await write(w, async (tx) => {
    for (const c of contactIds) await tx.execute("update contacts set last_reconnected_at = ?, updated_at = ?, _metadata = ? where id = ?", [now, now, meta(), c]);
  });
  await markDone(w, keys, true);
}

export async function updatePrefs(w: LocalWriter, p: { showNotes?: boolean; showFounderWatch?: boolean; reminderTime?: string }): Promise<FormState> {
  if (p.reminderTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.reminderTime)) return { error: "Pick a time like 08:00." };
  const sets: [string, unknown][] = [];
  if (p.showNotes !== undefined) sets.push(["show_notes", p.showNotes ? 1 : 0]);
  if (p.showFounderWatch !== undefined) sets.push(["show_founder_watch", p.showFounderWatch ? 1 : 0]);
  if (p.reminderTime !== undefined) sets.push(["reminder_time", p.reminderTime]);
  if (!sets.length) return;
  const now = ts();
  await write(w, async (tx) => {
    const has = await tx.getOptional("select 1 from user_prefs where id = ?", [w.userId]);
    if (has) await tx.execute(`update user_prefs set ${sets.map(([c]) => `${c} = ?`).join(", ")}, updated_at = ?, _metadata = ? where id = ?`, [...sets.map(([, v]) => v), now, meta(), w.userId]);
    else {
      await tx.execute(`insert into user_prefs (id, user_id, ${sets.map(([c]) => c).join(", ")}, updated_at, _metadata) values (?, ?, ${sets.map(() => "?").join(", ")}, ?, ?)`, [
        w.userId,
        w.userId,
        ...sets.map(([, v]) => v),
        now,
        meta(),
      ]);
    }
  });
}

export async function findPeople(w: LocalWriter, q: string): Promise<PersonRef[]> {
  return pickPeople((await loadPeopleLocal(w.db, w.feedDays)).people, q);
}
