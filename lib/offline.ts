// Offline copies of paid readings the reader has opened. A paid reading's text is never in
// the page itself (see LockedReader); it comes from /api/reading-content, a POST the service
// worker cannot cache. So the reader keeps its own copy in the Cache API, keyed by account,
// and falls back to it when the network is gone. Only entitled readers ever fetch the text,
// and the whole cache is deleted on sign-out.

// Must start with "strata-content", which the service worker keeps across its upgrades.
const CACHE = "strata-content-v1";

function key(uid: string, bookId: string, readingId: string): string {
  return `/__offline/reading/${encodeURIComponent(uid)}/${encodeURIComponent(bookId)}/${encodeURIComponent(readingId)}`;
}

function available(): boolean {
  return typeof caches !== "undefined";
}

export async function saveReading(
  uid: string,
  bookId: string,
  readingId: string,
  content: unknown,
): Promise<void> {
  if (!available()) return;
  const cache = await caches.open(CACHE);
  await cache.put(
    key(uid, bookId, readingId),
    new Response(JSON.stringify(content), {
      headers: { "Content-Type": "application/json" },
    }),
  );
}

export async function loadReading<T>(
  uid: string,
  bookId: string,
  readingId: string,
): Promise<T | null> {
  if (!available()) return null;
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key(uid, bookId, readingId));
  return hit ? ((await hit.json()) as T) : null;
}

export async function clearReadingCache(): Promise<void> {
  if (!available()) return;
  await caches.delete(CACHE);
}
