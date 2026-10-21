import { db, one } from "./db";
import { HttpError } from "./http";
import { storedTimeZone } from "./time";

// Things you do to a person from the feed or their page. Each checks the contact belongs to the user.

async function owned(userId: string, contactId: string) {
  if (!/^[0-9a-f-]{36}$/.test(contactId)) throw new HttpError(404, "not_found");
  const d = await db();
  if (!(await one(d, "select 1 from contacts where id = $1 and user_id = $2", [contactId, userId]))) throw new HttpError(404, "not_found");
  return d;
}

export async function setStarred(userId: string, contactId: string, on: boolean) {
  const d = await owned(userId, contactId);
  await d.query("update contacts set starred_at = case when $2 then coalesce(starred_at, now()) end, updated_at = now() where id = $1", [contactId, on]);
}

export async function addNote(userId: string, contactId: string, body: string, remindInDays: number | null) {
  const text = body.trim();
  if (!text) throw new HttpError(400, "empty_note", "Write something first.");
  if (text.length > 10_000) throw new HttpError(400, "note_too_long", "Notes can be up to 10,000 characters.");
  const d = await owned(userId, contactId);
  await d.query("insert into contact_notes (user_id, contact_id, body) values ($1, $2, $3)", [userId, contactId, text]);
  if (remindInDays) await setReminder(userId, contactId, remindInDays);
}

export async function deleteNote(userId: string, noteId: string) {
  const d = await db();
  await d.query("delete from contact_notes where id = $1 and user_id = $2", [noteId, userId]);
}

// One open reminder per person; setting a new one moves it.
export async function setReminder(userId: string, contactId: string, inDays: number | null) {
  const d = await owned(userId, contactId);
  await d.query("update reminders set done_at = now() where contact_id = $1 and done_at is null", [contactId]);
  if (inDays) {
    // Due at the user's default reminder time (Settings, 08:00 unless changed), on that day in their time zone.
    const tz = await storedTimeZone(d, userId);
    await d.query(
      `insert into reminders (user_id, contact_id, due_at)
       values ($1, $2, (date_trunc('day', now() at time zone $4) + ($3 || ' days')::interval
                        + coalesce((select reminder_time from user_prefs where user_id = $1), '08:00')::interval) at time zone $4)`,
      [userId, contactId, String(inDays), tz],
    );
  }
}

export async function setKeepInTouch(userId: string, contactId: string, everyDays: number | null) {
  const d = await owned(userId, contactId);
  if (everyDays) {
    await d.query(
      `insert into reconnect_cadences (contact_id, user_id, every_days) values ($1, $2, $3)
       on conflict (contact_id) do update set every_days = excluded.every_days, updated_at = now()`,
      [contactId, userId, everyDays],
    );
  } else {
    await d.query("delete from reconnect_cadences where contact_id = $1 and user_id = $2", [contactId, userId]);
  }
}

const KEY = /^(c:[0-9a-f-]{36}:[0-9T:-]{16}|n:\d{4}-\d{2}-\d{2})$/;

export async function setDone(userId: string, keys: string[], done: boolean) {
  const valid = keys.filter((k) => KEY.test(k)).slice(0, 500);
  if (!valid.length) return;
  const d = await db();
  if (done) {
    for (const k of valid) {
      await d.query("insert into feed_item_state (user_id, key) values ($1, $2) on conflict do nothing", [userId, k]);
    }
  } else {
    await d.query("delete from feed_item_state where user_id = $1 and key = any($2::text[])", [userId, valid]);
  }
}
