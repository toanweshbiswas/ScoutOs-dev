// A short-lived in-memory cache for the read models every page needs (feed, people, sync status).
// The embedded database runs one query at a time, so recomputing them on every navigation adds up.
// Anything that writes (user actions, sync results) calls bustReadCache() so changes show at once;
// the TTL only bounds how stale a view can get if something is missed.
const TTL_MS = 15_000;
const store = new Map<string, { at: number; value: Promise<unknown> }>();

export function memo<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as Promise<T>;
  const value = load();
  store.set(key, { at: Date.now(), value });
  value.catch(() => store.delete(key));
  return value;
}

export function bustReadCache() {
  store.clear();
}
