/**
 * Generic offline queue for idempotent upserts — the shape of every write
 * that is safe to send late: one row, identified by its conflict key, whose
 * last value wins (attendance, and later weighings, feeding codes …).
 *
 * A row is kept here when its save fails for lack of a network and is sent by
 * `useUpsertQueue` when the connection returns. One entry per row per user:
 * queuing the same row again replaces the earlier value.
 *
 * `row` is exactly what is upserted, so callers must put only ids, dates and
 * values in it — never a learner's name or another personal field — and the
 * `label` shown when the database refuses a row must not carry one either.
 */

import { STORES, listByOwner, openDb, run } from "./db";

export interface QueuedUpsert {
  /** `${ownerId}:${table}:${rowKey}` */
  key: string;
  ownerId: string;
  table: string;
  /**
   * "upsert" (default) writes `row`; "delete" removes the rows matching every
   * column of `row` — for a cell cleared back to blank. Either way the last
   * change to a row wins, since both share its `rowKey`.
   */
  op?: "upsert" | "delete";
  /** The `onConflict` columns of the upsert. */
  onConflict: string;
  /**
   * Insert-if-absent (`ON CONFLICT DO NOTHING`): for a new entry carrying a
   * device-made `client_ref`, so a retry after a lost response never files it
   * twice and never needs UPDATE rights.
   */
  ignoreDuplicates?: boolean;
  /** Groups entries for display and for sending, e.g. a section id. */
  scope: string;
  /** The row's identity within its table, e.g. `${studentId}:${date}`. */
  rowKey: string;
  row: Record<string, unknown>;
  label: string;
  queuedAt: number;
}

export interface FailedUpsert extends QueuedUpsert {
  message: string;
  failedAt: number;
}

export type NewUpsert = Omit<QueuedUpsert, "key" | "queuedAt" | "ownerId">;

const QUEUE = STORES.upsertQueue;
const FAILED = STORES.upsertFailed;

export function upsertKey(ownerId: string, table: string, rowKey: string): string {
  return `${ownerId}:${table}:${rowKey}`;
}

/**
 * Oldest first, grouped by (table, onConflict, scope) — rows of one group can
 * go in a single upsert.
 */
export function groupUpserts(entries: QueuedUpsert[]): QueuedUpsert[][] {
  const groups = new Map<string, QueuedUpsert[]>();
  [...entries]
    .sort((a, b) => a.queuedAt - b.queuedAt)
    .forEach((e) => {
      const id = `${e.table}|${e.op ?? "upsert"}|${e.onConflict}|${e.ignoreDuplicates ? 1 : 0}|${e.scope}`;
      const list = groups.get(id) ?? [];
      list.push(e);
      groups.set(id, list);
    });
  return [...groups.values()];
}

export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Store (or replace) several rows in one transaction. */
export async function queueUpserts(
  ownerId: string,
  entries: NewUpsert[]
): Promise<QueuedUpsert[]> {
  const now = Date.now();
  const full = entries.map((e) => ({
    ...e,
    ownerId,
    key: upsertKey(ownerId, e.table, e.rowKey),
    queuedAt: now,
  }));
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([QUEUE, FAILED], "readwrite");
    const queue = tx.objectStore(QUEUE);
    const failed = tx.objectStore(FAILED);
    full.forEach((e) => {
      queue.put(e);
      // A newer value supersedes an earlier refusal of the same row.
      failed.delete(e.key);
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return full;
}

export async function listUpserts(ownerId: string, table: string): Promise<QueuedUpsert[]> {
  const rows = await listByOwner<QueuedUpsert>(QUEUE, ownerId);
  return rows.filter((r) => r.table === table);
}

export async function listFailedUpserts(
  ownerId: string,
  table: string
): Promise<FailedUpsert[]> {
  const rows = await listByOwner<FailedUpsert>(FAILED, ownerId);
  return rows.filter((r) => r.table === table);
}

/**
 * Remove sent entries — except any row queued again while it was on its way,
 * whose newer value stays queued. Optionally record them as refused.
 */
export async function settleUpserts(
  entries: QueuedUpsert[],
  refusal?: string
): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([QUEUE, FAILED], "readwrite");
    const queue = tx.objectStore(QUEUE);
    const failed = tx.objectStore(FAILED);
    entries.forEach((entry) => {
      const get = queue.get(entry.key);
      get.onsuccess = () => {
        const current = get.result as QueuedUpsert | undefined;
        if (!current || current.queuedAt !== entry.queuedAt) return;
        queue.delete(entry.key);
        if (refusal !== undefined) {
          const row: FailedUpsert = { ...entry, message: refusal, failedAt: Date.now() };
          failed.put(row);
        }
      };
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** A direct save succeeded: older queued values for these rows are stale. */
export async function discardUpserts(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([QUEUE, FAILED], "readwrite");
    keys.forEach((k) => {
      tx.objectStore(QUEUE).delete(k);
      tx.objectStore(FAILED).delete(k);
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function dismissFailedUpsert(key: string): Promise<void> {
  await run(FAILED, "readwrite", (s) => s.delete(key));
}
