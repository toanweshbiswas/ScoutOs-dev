import { db, one, type Db } from "./db";
import { HttpError } from "./http";
import { bustReadCache } from "./memo";
import { GROUP_COLORS } from "./people-model";

// Edits made in the Mac app, uploaded from its on-device copy (offline-first stage 3, docs/powersync.md): each is
// one row change PowerSync recorded on the device (put = a new row, patch = changed fields, delete), with when it
// was made. They're applied here with the same rules as the website's own edits (lib/people.ts, lib/crm.ts): only
// to the user's own rows, only the fields people can edit, only valid values. Newest change wins, per field: a
// field changed on the server after the device's edit keeps the server's value (field_times, migration 0020).
//
// An edit that can't apply (the person or group is gone, a bad value) is skipped, so it can't block the ones after
// it; anything else (the database is down) fails the whole upload and the device tries again later.

export interface UploadOp {
  op: "PUT" | "PATCH" | "DELETE";
  table: string;
  id: string;
  data?: Record<string, unknown>;
  at?: string; // when the edit was made on the device
}

export interface UploadResult {
  applied: number;
  skipped: { index: number; reason: string }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FEED_KEY = /^(c:[0-9a-f-]{36}:[0-9T:-]{16}|n:\d{4}-\d{2}-\d{2})$/; // same as lib/people.ts
const skip = (reason: string): never => {
  throw new HttpError(400, reason);
};

const uuid = (v: unknown, what = "id"): string => (typeof v === "string" && UUID.test(v) ? v : skip(`bad_${what}`));
// A time, or null. Never later than now (a device clock that's ahead can't win every conflict).
const time = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  const t = new Date(String(v));
  if (Number.isNaN(t.getTime())) skip("bad_time");
  return new Date(Math.min(t.getTime(), Date.now())).toISOString();
};
const flag = (v: unknown): boolean => v === true || v === 1 || v === "1" || v === "true";
const days = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 730 ? n : skip("bad_cadence");
};

async function ownContacts(t: Db, userId: string, ids: string[]) {
  const rows = await t.query<{ id: string }>("select id from contacts where user_id = $1 and id = any($2::uuid[])", [userId, ids]);
  if (rows.length !== new Set(ids).size) skip("not_found");
}

async function ownGroup(t: Db, userId: string, id: string) {
  if (!(await one(t, "select 1 from contact_groups where id = $1 and user_id = $2", [id, userId]))) skip("not_found");
}

// Changes the fields of one row whose own edit is newer than the field's last change; stamps them with the edit's
// time (the field_times trigger reads sapienos.edit_time). Returns false when the row isn't there.
async function patchNewest(t: Db, table: string, where: string, key: unknown[], fields: Record<string, unknown>, at: string, touch = true): Promise<boolean> {
  const row = await one<{ field_times: Record<string, string> | null }>(t, `select field_times from ${table} where ${where}`, key);
  if (!row) return false;
  const times = row.field_times ?? {};
  const keep = Object.entries(fields).filter(([f]) => !times[f] || new Date(times[f]).getTime() <= new Date(at).getTime());
  if (!keep.length) return true;
  await t.query("select set_config('sapienos.edit_time', $1, true)", [at]);
  const sets = keep.map(([f], i) => `${f} = $${key.length + i + 1}`).join(", ");
  await t.query(`update ${table} set ${sets}${touch ? ", updated_at = now()" : ""} where ${where}`, [...key, ...keep.map(([, v]) => v)]);
  return true;
}

// The fields of `data` that are in `allowed`, through their checks.
function pick(data: Record<string, unknown> | undefined, allowed: Record<string, (v: unknown) => unknown>) {
  const out: Record<string, unknown> = {};
  for (const [f, check] of Object.entries(allowed)) if (data && f in data) out[f] = check(data[f]);
  return out;
}

async function applyOne(t: Db, userId: string, o: UploadOp, at: string) {
  const d = o.data;
  switch (o.table) {
    case "contacts": {
      if (o.op !== "PATCH") skip("not_allowed");
      const id = uuid(o.id);
      const fields = pick(d, {
        starred_at: time,
        archived_at: time,
        archived_reason: (v) => (v === null || v === "user" ? v : skip("bad_reason")),
        last_reconnected_at: time,
      });
      if (!Object.keys(fields).length) return;
      if (!(await patchNewest(t, "contacts", "id = $1 and user_id = $2 and merged_into_id is null", [id, userId], fields, at))) skip("not_found");
      return;
    }
    case "contact_notes": {
      const id = uuid(o.id);
      if (o.op === "DELETE") return void (await t.query("delete from contact_notes where id = $1 and user_id = $2", [id, userId]));
      const fields = pick(d, {
        body: (v) => {
          const b = String(v ?? "").trim();
          return b && b.length <= 10_000 ? b : skip("bad_note");
        },
      });
      if (o.op === "PUT") {
        const contact = uuid(d?.contact_id, "contact");
        await ownContacts(t, userId, [contact]);
        if (!("body" in fields)) skip("bad_note");
        await t.query("select set_config('sapienos.edit_time', $1, true)", [at]);
        const r = await t.query(
          `insert into contact_notes (id, user_id, contact_id, body, created_at) values ($1, $2, $3, $4, coalesce($5::timestamptz, now()))
           on conflict (id) do nothing returning id`,
          [id, userId, contact, fields.body, time(d?.created_at)],
        );
        if (r.length) return;
      }
      if (!(await patchNewest(t, "contact_notes", "id = $1 and user_id = $2", [id, userId], fields, at))) skip("not_found");
      return;
    }
    case "reminders": {
      const id = uuid(o.id);
      if (o.op === "DELETE") return void (await t.query("delete from reminders where id = $1 and user_id = $2", [id, userId]));
      const fields = pick(d, { due_at: time, done_at: time });
      if (o.op === "PUT") {
        const contact = uuid(d?.contact_id, "contact");
        await ownContacts(t, userId, [contact]);
        if (!fields.due_at) skip("bad_time");
        await t.query("select set_config('sapienos.edit_time', $1, true)", [at]);
        const r = await t.query(
          `insert into reminders (id, user_id, contact_id, due_at, done_at, created_at) values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()))
           on conflict (id) do nothing returning id`,
          [id, userId, contact, fields.due_at, fields.done_at ?? null, time(d?.created_at)],
        );
        if (r.length) return;
      }
      if (!(await patchNewest(t, "reminders", "id = $1 and user_id = $2", [id, userId], fields, at, false))) skip("not_found");
      return;
    }
    case "reconnect_cadences": {
      const contact = uuid(o.id, "contact"); // its sync id is the contact's
      if (o.op === "DELETE") return void (await t.query("delete from reconnect_cadences where contact_id = $1 and user_id = $2", [contact, userId]));
      const fields = pick(d, { every_days: (v) => days(v) ?? skip("bad_cadence") });
      if (await patchNewest(t, "reconnect_cadences", "contact_id = $1 and user_id = $2", [contact, userId], fields, at)) return;
      if (o.op !== "PUT") skip("not_found");
      await ownContacts(t, userId, [contact]);
      await t.query("select set_config('sapienos.edit_time', $1, true)", [at]);
      await t.query(
        `insert into reconnect_cadences (contact_id, user_id, every_days, created_at) values ($1, $2, $3, coalesce($4::timestamptz, now()))
         on conflict (contact_id) do nothing`,
        [contact, userId, fields.every_days ?? skip("bad_cadence"), time(d?.created_at)],
      );
      return;
    }
    case "feed_item_state": {
      const key = FEED_KEY.test(o.id) ? o.id : skip("bad_key"); // its sync id is the key
      if (o.op === "DELETE") return void (await t.query("delete from feed_item_state where user_id = $1 and key = $2", [userId, key]));
      await t.query("insert into feed_item_state (user_id, key) values ($1, $2) on conflict do nothing", [userId, key]);
      return;
    }
    case "contact_groups": {
      const id = uuid(o.id);
      if (o.op === "DELETE") return void (await t.query("delete from contact_groups where id = $1 and user_id = $2", [id, userId]));
      const fields = pick(d, {
        name: (v) => {
          const n = String(v ?? "").trim().slice(0, 80);
          return n || skip("bad_name");
        },
        color: (v) => (typeof v === "string" && v in GROUP_COLORS ? v : skip("bad_color")),
        cadence_days: days,
      });
      if (o.op === "PUT") {
        await t.query("select set_config('sapienos.edit_time', $1, true)", [at]);
        const r = await t.query(
          `insert into contact_groups (id, user_id, name, color, cadence_days, created_at)
           values ($1, $2, $3, coalesce($4, 'grey'), $5, coalesce($6::timestamptz, now())) on conflict (id) do nothing returning id`,
          [id, userId, fields.name ?? "New Group", fields.color ?? null, fields.cadence_days ?? null, time(d?.created_at)],
        );
        if (r.length) return;
      }
      if (!(await patchNewest(t, "contact_groups", "id = $1 and user_id = $2", [id, userId], fields, at))) skip("not_found");
      return;
    }
    case "contact_group_members": {
      const [g, c] = o.id.split(":"); // its sync id is group:contact
      const group = uuid(g, "group");
      const contact = uuid(c, "contact");
      if (o.op === "DELETE") return void (await t.query("delete from contact_group_members where group_id = $1 and contact_id = $2 and user_id = $3", [group, contact, userId]));
      await ownGroup(t, userId, group);
      await ownContacts(t, userId, [contact]);
      await t.query(
        "insert into contact_group_members (group_id, contact_id, user_id, added_at) values ($1, $2, $3, coalesce($4::timestamptz, now())) on conflict do nothing",
        [group, contact, userId, time(d?.added_at)],
      );
      return;
    }
    case "contact_relations": {
      const [x, y] = o.id.split(":"); // its sync id is a:b, a before b
      const a = uuid(x, "contact");
      const b = uuid(y, "contact");
      if (a >= b) skip("bad_pair");
      if (o.op === "DELETE") return void (await t.query("delete from contact_relations where a_id = $1 and b_id = $2 and user_id = $3", [a, b, userId]));
      await ownContacts(t, userId, [a, b]);
      await t.query("insert into contact_relations (user_id, a_id, b_id) values ($1, $2, $3) on conflict do nothing", [userId, a, b]);
      return;
    }
    case "duplicate_ignores": {
      const ids = o.id.split(",").map((x) => uuid(x, "contact")); // its sync id is the sorted ids
      if (ids.length < 2 || [...ids].sort().join(",") !== o.id) skip("bad_key");
      if (o.op === "DELETE") return void (await t.query("delete from duplicate_ignores where user_id = $1 and key = $2", [userId, o.id]));
      await ownContacts(t, userId, ids);
      await t.query("insert into duplicate_ignores (user_id, key) values ($1, $2) on conflict do nothing", [userId, o.id]);
      return;
    }
    case "user_prefs": {
      if (o.id !== userId || o.op === "DELETE") skip("not_allowed");
      const fields = pick(d, {
        show_notes: flag,
        show_founder_watch: flag,
        reminder_time: (v) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : skip("bad_time")),
      });
      await t.query("insert into user_prefs (user_id) values ($1) on conflict (user_id) do nothing", [userId]);
      await patchNewest(t, "user_prefs", "user_id = $1", [userId], fields, at);
      return;
    }
    default:
      skip("not_allowed");
  }
}

export async function applyUploads(userId: string, ops: UploadOp[]): Promise<UploadResult> {
  const d = await db();
  const result: UploadResult = { applied: 0, skipped: [] };
  for (const [index, o] of ops.entries()) {
    const at = time(o.at) ?? new Date().toISOString();
    try {
      // One transaction per edit: one that can't apply doesn't undo the rest.
      await d.tx((t) => applyOne(t, userId, o, at));
      result.applied++;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      result.skipped.push({ index, reason: e.message });
    }
  }
  if (result.applied) bustReadCache();
  return result;
}
