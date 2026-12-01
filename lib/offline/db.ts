/**
 * The one IndexedDB database behind every offline queue (`sms-offline`).
 *
 * Each store is keyed by `key` and indexed by `ownerId` — the signed-in user —
 * so a second person on the same device never sends or sees another's queued
 * writes. Adding a store means bumping DB_VERSION and listing it in STORES;
 * existing stores are never dropped, so an upgrade keeps what is queued.
 */

export const STORES = {
  /** Class Record scores (lib/offline/scoreQueue.ts). */
  scoreQueue: "class_record_score_queue",
  scoreFailed: "class_record_score_failed",
  /** Generic upserts, e.g. attendance (lib/offline/upsertQueue.ts). */
  upsertQueue: "upsert_queue",
  upsertFailed: "upsert_failed",
} as const;

const DB_NAME = "sms-offline";
const DB_VERSION = 2;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of Object.values(STORES)) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: "key" }).createIndex(
            "ownerId",
            "ownerId"
          );
        }
      }
    };
    // Another tab still holds the old version open: it must let go.
    req.onblocked = () => reject(new Error("Offline storage is busy in another tab."));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  // A failed open (private mode, storage blocked) must not stick forever.
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

export function run<T>(
  store: string,
  mode: IDBTransactionMode,
  body: (s: IDBObjectStore) => IDBRequest<T> | void
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = body(tx.objectStore(store));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      })
  );
}

export function listByOwner<T>(store: string, ownerId: string): Promise<T[]> {
  return run<T[]>(store, "readonly", (s) =>
    s.index("ownerId").getAll(ownerId)
  ).then((rows) => rows ?? []);
}

interface MaybePostgrestError {
  code?: string | null;
  message?: string | null;
}

/**
 * True when a failed request never reached the database — the case worth
 * queuing. supabase-js turns a rejected `fetch` into an error with an empty
 * `code` and the browser's error text as its message ("TypeError: Failed to
 * fetch", "AbortError: …" on a timeout); anything the database itself refused
 * carries a code (23514, 42501, PGRST…) and must not be retried blindly.
 */
export function isNetworkError(
  error: MaybePostgrestError | null | undefined,
  online: boolean = typeof navigator === "undefined" ? true : navigator.onLine
): boolean {
  if (!error) return false;
  if (!online) return true;
  if (error.code) return false;
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|network error|aborterror/i.test(
    error.message ?? ""
  );
}
