"use client";

import { supabase } from "@/lib/supabase/client";
import { isNetworkError } from "@/lib/offline/db";
import {
  FailedUpsert,
  NewUpsert,
  QueuedUpsert,
  chunk,
  discardUpserts,
  dismissFailedUpsert,
  groupUpserts,
  listFailedUpserts,
  listUpserts,
  queueUpserts,
  settleUpserts,
} from "@/lib/offline/upsertQueue";
import { useCallback, useEffect, useRef, useState } from "react";

/** How often a stuck queue (or a lost connection) is retried. */
const RETRY_MS = 15_000;
/** Rows per upsert when sending the queue. */
const BATCH = 200;

interface Handlers {
  /** Rows of this scope reached the database. */
  onSynced?: (entries: QueuedUpsert[]) => void;
  /** The database refused a queued row; it is listed in `failed`. */
  onRefused?: (entry: QueuedUpsert, message: string) => void;
}

/**
 * Connection state and the offline queue for one table's upserts (and the
 * deletes that clear a cell)
 * (lib/offline/upsertQueue.ts).
 *
 * `offline` is true when the browser says so **or** a request just failed for
 * lack of a network — `navigator.onLine` stays true on a Wi-Fi with no
 * internet behind it, which is the usual case at a school.
 *
 * Callers save like this:
 *   - `offline || queued.length > 0` → `enqueue(rows, { lost: offline })`,
 *     so a newer value always lands after an older queued one;
 *   - otherwise upsert directly; on `isNetworkError` → `enqueue(rows, { lost: true })`.
 */
export function useUpsertQueue(
  ownerId: string | null,
  table: string,
  handlers: Handlers = {}
) {
  const [online, setOnline] = useState(
    typeof navigator === "undefined" ? true : navigator.onLine
  );
  const [connectionLost, setConnectionLost] = useState(false);
  const [queued, setQueued] = useState<QueuedUpsert[]>([]);
  const [failed, setFailed] = useState<FailedUpsert[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [storageOk, setStorageOk] = useState(true);

  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  const flushing = useRef(false);
  const again = useRef(false);
  const lostRef = useRef(false);
  useEffect(() => {
    lostRef.current = connectionLost;
  }, [connectionLost]);

  const refresh = useCallback(async () => {
    if (!ownerId) return;
    try {
      const [q, f] = await Promise.all([
        listUpserts(ownerId, table),
        listFailedUpserts(ownerId, table),
      ]);
      setQueued(q);
      setFailed(f);
      setStorageOk(true);
    } catch {
      setStorageOk(false);
    }
  }, [ownerId, table]);

  /** Send one batch; on a refusal, row by row to find the one refused. */
  const sendBatch = useCallback(
    async (batch: QueuedUpsert[]): Promise<"ok" | "offline"> => {
      const first = batch[0];
      if (first.op === "delete" && batch.length > 1) {
        // Deletes go one row at a time: each matches on its own columns.
        for (const entry of batch) {
          if ((await sendBatch([entry])) === "offline") return "offline";
        }
        return "ok";
      }
      const { error } =
        first.op === "delete"
          ? await supabase.from(first.table).delete().match(first.row)
          : await supabase.from(first.table).upsert(
              batch.map((e) => e.row),
              {
                onConflict: first.onConflict,
                ignoreDuplicates: !!first.ignoreDuplicates,
              }
            );
      if (error && isNetworkError(error)) return "offline";
      if (!error) {
        await settleUpserts(batch);
        handlersRef.current.onSynced?.(batch);
        return "ok";
      }
      if (batch.length > 1) {
        for (const entry of batch) {
          if ((await sendBatch([entry])) === "offline") return "offline";
        }
        return "ok";
      }
      const message = error.message || "The change was refused.";
      await settleUpserts(batch, message);
      handlersRef.current.onRefused?.(batch[0], message);
      return "ok";
    },
    []
  );

  const flush = useCallback(async () => {
    if (!ownerId) return;
    if (flushing.current) {
      again.current = true;
      return;
    }
    flushing.current = true;
    again.current = false;
    setSyncing(true);
    try {
      let entries: QueuedUpsert[];
      try {
        entries = await listUpserts(ownerId, table);
      } catch {
        setStorageOk(false);
        return;
      }

      if (entries.length === 0) {
        if (lostRef.current) {
          // Nothing to send: just find out whether the database answers.
          const { error } = await supabase
            .from(table)
            .select("*", { head: true })
            .limit(1);
          if (!isNetworkError(error)) setConnectionLost(false);
        }
        return;
      }

      for (const group of groupUpserts(entries)) {
        for (const batch of chunk(group, BATCH)) {
          if ((await sendBatch(batch)) === "offline") {
            setConnectionLost(true);
            return;
          }
        }
      }
      setConnectionLost(false);
    } finally {
      flushing.current = false;
      setSyncing(false);
      await refresh();
    }
  }, [ownerId, table, refresh, sendBatch]);

  // Send anything left from an earlier visit as soon as the page opens.
  useEffect(() => {
    flush();
  }, [flush]);

  // Something queued during a flush is sent right after it.
  useEffect(() => {
    if (!syncing && again.current && !lostRef.current) flush();
  }, [syncing, flush]);

  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      flush();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, [flush]);

  const needsRetry = queued.length > 0 || connectionLost;
  useEffect(() => {
    if (!needsRetry || !online) return;
    const id = setInterval(() => flush(), RETRY_MS);
    return () => clearInterval(id);
  }, [needsRetry, online, flush]);

  /**
   * Keep rows for sending later. `lost` says the connection is down;
   * otherwise they only wait behind older queued rows and are sent straight
   * away. False if they could not be stored (storage blocked).
   */
  const enqueue = useCallback(
    async (rows: NewUpsert[], { lost }: { lost: boolean }) => {
      if (!ownerId) return false;
      try {
        await queueUpserts(ownerId, rows);
        if (lost) setConnectionLost(true);
        await refresh();
        if (!lost) flush();
        return true;
      } catch {
        setStorageOk(false);
        return false;
      }
    },
    [ownerId, refresh, flush]
  );

  /** A direct save of these rows succeeded; drop any older queued values. */
  const discard = useCallback(
    async (rowKeys: string[]) => {
      if (!ownerId) return;
      const keys = queued
        .filter((q) => rowKeys.includes(q.rowKey))
        .map((q) => q.key);
      if (keys.length === 0) return;
      try {
        await discardUpserts(keys);
      } finally {
        await refresh();
      }
    },
    [ownerId, queued, refresh]
  );

  const dismiss = useCallback(
    async (key: string) => {
      try {
        await dismissFailedUpsert(key);
      } finally {
        await refresh();
      }
    },
    [refresh]
  );

  return {
    offline: !online || connectionLost,
    queued,
    failed,
    syncing,
    storageOk,
    flush,
    enqueue,
    discard,
    dismiss,
    reportNetworkFailure: () => setConnectionLost(true),
  };
}
