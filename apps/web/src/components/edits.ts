import * as server from "@/app/actions";
import type { GroupColor, Prefs } from "@/lib/crm";
import * as local from "@/lib/local/edits";

// The edits the app's buttons and forms make. Inside the Mac app's single page (components/mac/screens.tsx) they
// are saved to the on-device copy first and uploaded when online (lib/local/edits.ts); everywhere else (the
// website, the Mac app's server-drawn pages) they're the server actions in app/actions.ts, as before.

let writer: local.LocalWriter | null = null;
export const setLocalWriter = (w: local.LocalWriter | null) => {
  writer = w;
};

export const starPerson = (contactId: string, on: boolean) => (writer ? local.starPerson(writer, contactId, on) : server.starPerson(contactId, on));
export const keepInTouch = (contactId: string, everyDays: number | null) => (writer ? local.keepInTouch(writer, contactId, everyDays) : server.keepInTouch(contactId, everyDays));
export const remindIn = (contactId: string, days: number | null) => (writer ? local.remindIn(writer, contactId, days) : server.remindIn(contactId, days));
export const saveNote = (contactId: string, body: string, remindInDays: number | null) =>
  writer ? local.saveNote(writer, contactId, body, remindInDays) : server.saveNote(contactId, body, remindInDays);
export const removeNote = (noteId: string) => (writer ? local.removeNote(writer, noteId) : server.removeNote(noteId));
export const markDone = (keys: string[], done: boolean) => (writer ? local.markDone(writer, keys, done) : server.markDone(keys, done));
export const newGroup = () => (writer ? local.newGroup(writer) : server.newGroup());
export const editGroup = (groupId: string, patch: { name?: string; color?: GroupColor; cadenceDays?: number | null }) =>
  writer ? local.editGroup(writer, groupId, patch) : server.editGroup(groupId, patch);
export const removeGroup = (groupId: string) => (writer ? local.removeGroup(writer, groupId) : server.removeGroup(groupId));
export const groupMembers = (groupId: string, contactIds: string[], add: boolean) =>
  writer ? local.groupMembers(writer, groupId, contactIds, add) : server.groupMembers(groupId, contactIds, add);
export const relatePeople = (contactId: string, otherId: string, on: boolean) =>
  writer ? local.relatePeople(writer, contactId, otherId, on) : server.relatePeople(contactId, otherId, on);
export const archivePeople = (contactIds: string[], archived: boolean) => (writer ? local.archivePeople(writer, contactIds, archived) : server.archivePeople(contactIds, archived));
export const ignoreDuplicates = (contactIds: string[]) => (writer ? local.ignoreDuplicates(writer, contactIds) : server.ignoreDuplicates(contactIds));
export const reconnectDone = (keys: string[], contactIds: string[]) => (writer ? local.reconnectDone(writer, keys, contactIds) : server.reconnectDone(keys, contactIds));
export const updatePrefs = (p: Partial<Prefs>) => (writer ? local.updatePrefs(writer, p) : server.updatePrefs(p));
export const findPeople = (q: string) => (writer ? local.findPeople(writer, q) : server.findPeople(q));

// These need the server (LinkedIn, the AI, merging): online only, everywhere.
export { askNetwork, logout, mergeDuplicates, pauseFetching, retryLinkedInNow, switchLinkedIn, syncNow } from "@/app/actions";
