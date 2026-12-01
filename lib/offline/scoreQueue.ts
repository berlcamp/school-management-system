/**
 * Offline queue for Class Record scores.
 *
 * A score save is one upsert keyed on (item_id, student_id), so sending the
 * same save twice, or late, gives the same result. When a save fails because
 * the connection is down, the score is kept here — in the browser's IndexedDB,
 * so it survives a closed tab — and sent once the connection returns.
 *
 * Only ids, the number typed and the item's label are stored: never a
 * learner's name or any other personal field. Entries are keyed by the signed
 * in user (`ownerId`), so a second person on the same device never sends — or
 * sees — someone else's queued scores.
 *
 * Only scores are queued. Everything else on the class record (items, weights,
 * layout, posting) needs the server and is disabled while offline.
 */

export interface QueuedScore {
  /** `${ownerId}:${itemId}:${studentId}` — one entry per cell per user. */
  key: string;
  ownerId: string;
  recordId: string;
  itemId: string;
  studentId: string;
  rawScore: number | null;
  /** Shown in the failed-sync list; an item label is not personal data. */
  itemLabel: string;
  /** Distinguishes a newer value for the same cell from the one being sent. */
  queuedAt: number;
}

export interface FailedScore extends QueuedScore {
  message: string;
  failedAt: number;
}

const DB_NAME = "sms-offline";
const DB_VERSION = 1;
const QUEUE = "class_record_score_queue";
const FAILED = "class_record_score_failed";

export function scoreKey(ownerId: string, itemId: string, studentId: string): string {
  return `${ownerId}:${itemId}:${studentId}`;
}

interface MaybePostgrestError {
  code?: string | null;
  message?: string | null;
}

/**
 * True when a failed request never reached the database — the case worth
 * queuing. supabase-js turns a rejected `fetch` into an error with an empty
 * `code` and the browser's TypeError text as its message; anything the
 * database itself refused carries a code (23514, 42501, PGRST…) and must not
 * be retried blindly.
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

/** Lay queued values over what the database returned, for one record. */
export function overlayQueued(
  scores: Record<string, Record<string, number | null>>,
  queued: QueuedScore[],
  recordId: string
): Record<string, Record<string, number | null>> {
  const out: Record<string, Record<string, number | null>> = {};
  Object.entries(scores).forEach(([sid, row]) => (out[sid] = { ...row }));
  queued
    .filter((q) => q.recordId === recordId)
    .forEach((q) => {
      out[q.studentId] = { ...(out[q.studentId] || {}), [q.itemId]: q.rawScore };
    });
  return out;
}

/** Oldest first, grouped by record — the order the queue is sent in. */
export function groupByRecord(queued: QueuedScore[]): Map<string, QueuedScore[]> {
  const groups = new Map<string, QueuedScore[]>();
  [...queued]
    .sort((a, b) => a.queuedAt - b.queuedAt)
    .forEach((q) => {
      const list = groups.get(q.recordId) ?? [];
      list.push(q);
      groups.set(q.recordId, list);
    });
  return groups;
}

// ----- IndexedDB -------------------------------------------------------------

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [QUEUE, FAILED]) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: "key" }).createIndex(
            "ownerId",
            "ownerId"
          );
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  // A failed open (private mode, storage blocked) must not stick forever.
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function run<T>(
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

function listByOwner<T>(store: string, ownerId: string): Promise<T[]> {
  return run<T[]>(store, "readonly", (s) =>
    s.index("ownerId").getAll(ownerId)
  ).then((rows) => rows ?? []);
}

/** Store (or replace) the pending value of one cell. */
export async function queueScore(
  entry: Omit<QueuedScore, "key" | "queuedAt">
): Promise<QueuedScore> {
  const full: QueuedScore = {
    ...entry,
    key: scoreKey(entry.ownerId, entry.itemId, entry.studentId),
    queuedAt: Date.now(),
  };
  await run(QUEUE, "readwrite", (s) => s.put(full));
  // A newer value supersedes an earlier refusal of the same cell.
  await run(FAILED, "readwrite", (s) => s.delete(full.key));
  return full;
}

export function listQueued(ownerId: string): Promise<QueuedScore[]> {
  return listByOwner<QueuedScore>(QUEUE, ownerId);
}

export function listFailed(ownerId: string): Promise<FailedScore[]> {
  return listByOwner<FailedScore>(FAILED, ownerId);
}

/**
 * Remove a sent entry — but only if the cell was not edited again while it
 * was on its way, in which case the newer value stays queued.
 */
export async function removeQueued(entry: QueuedScore): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(QUEUE, "readwrite");
    const store = tx.objectStore(QUEUE);
    const get = store.get(entry.key);
    get.onsuccess = () => {
      const current = get.result as QueuedScore | undefined;
      if (current && current.queuedAt === entry.queuedAt) store.delete(entry.key);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** A direct save succeeded: any older queued value for the cell is stale. */
export async function discardQueuedCell(
  ownerId: string,
  itemId: string,
  studentId: string
): Promise<void> {
  const key = scoreKey(ownerId, itemId, studentId);
  await run(QUEUE, "readwrite", (s) => s.delete(key));
  await run(FAILED, "readwrite", (s) => s.delete(key));
}

/** The database refused a queued score: keep it for the teacher to see. */
export async function markFailed(entry: QueuedScore, message: string): Promise<void> {
  const failed: FailedScore = { ...entry, message, failedAt: Date.now() };
  await run(FAILED, "readwrite", (s) => s.put(failed));
  await removeQueued(entry);
}

export async function dismissFailed(key: string): Promise<void> {
  await run(FAILED, "readwrite", (s) => s.delete(key));
}
