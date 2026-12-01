"use client";

import { supabase } from "@/lib/supabase/client";
import {
  FailedScore,
  QueuedScore,
  discardQueuedCell,
  dismissFailed,
  groupByRecord,
  isNetworkError,
  listFailed,
  listQueued,
  markFailed,
  queueScore,
  removeQueued,
} from "@/lib/offline/scoreQueue";
import { useCallback, useEffect, useRef, useState } from "react";

/** How often a stuck queue (or a lost connection) is retried. */
const RETRY_MS = 15_000;

interface Handlers {
  /** A queued score reached the database. */
  onSynced: (entry: QueuedScore) => void;
  /** The database refused a queued score (e.g. over the item's HPS). */
  onRefused: (entry: QueuedScore, message: string) => void;
  /** At least one score of this record was sent: its grades need posting. */
  onRecordFlushed: (recordId: string) => void;
  /** The connection came back with nothing queued. */
  onReconnect: () => void;
}

/**
 * Connection state and the offline score queue for the class record.
 *
 * `offline` is true when the browser says so **or** a request just failed for
 * lack of a network — `navigator.onLine` stays true on a Wi-Fi with no
 * internet behind it, which is the usual case at a school.
 */
export function useScoreSync(ownerId: string | null, handlers: Handlers) {
  const [online, setOnline] = useState(
    typeof navigator === "undefined" ? true : navigator.onLine
  );
  const [connectionLost, setConnectionLost] = useState(false);
  const [queued, setQueued] = useState<QueuedScore[]>([]);
  const [failed, setFailed] = useState<FailedScore[]>([]);
  const [syncing, setSyncing] = useState(false);
  // False when IndexedDB cannot be opened (storage blocked): saves then fail
  // the old way instead of pretending to be kept.
  const [storageOk, setStorageOk] = useState(true);

  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  const flushing = useRef(false);
  // Something was queued while a flush was running: run again after it.
  const again = useRef(false);
  const lostRef = useRef(false);
  useEffect(() => {
    lostRef.current = connectionLost;
  }, [connectionLost]);

  const refresh = useCallback(async () => {
    if (!ownerId) return;
    try {
      const [q, f] = await Promise.all([listQueued(ownerId), listFailed(ownerId)]);
      setQueued(q);
      setFailed(f);
      setStorageOk(true);
    } catch {
      setStorageOk(false);
    }
  }, [ownerId]);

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
      let entries: QueuedScore[];
      try {
        entries = await listQueued(ownerId);
      } catch {
        setStorageOk(false);
        return;
      }

      if (entries.length === 0) {
        if (lostRef.current) {
          // Nothing to send: just find out whether the database answers.
          const { error } = await supabase
            .from("sms_class_records")
            .select("id")
            .limit(1);
          if (!isNetworkError(error)) {
            setConnectionLost(false);
            handlersRef.current.onReconnect();
          }
        }
        return;
      }

      for (const [recordId, group] of groupByRecord(entries)) {
        let sent = 0;
        for (const entry of group) {
          const { error } = await supabase.from("sms_class_record_scores").upsert(
            {
              item_id: Number(entry.itemId),
              student_id: Number(entry.studentId),
              raw_score: entry.rawScore,
            },
            { onConflict: "item_id,student_id" }
          );
          if (error && isNetworkError(error)) {
            // Still offline: keep everything that is left and try later.
            setConnectionLost(true);
            if (sent > 0) handlersRef.current.onRecordFlushed(recordId);
            return;
          }
          if (error) {
            const message =
              error.code === "23514"
                ? error.message
                : error.code === "23503"
                  ? "The item or learner no longer exists in this class record."
                  : error.message || "The score was refused.";
            await markFailed(entry, message);
            handlersRef.current.onRefused(entry, message);
            continue;
          }
          await removeQueued(entry);
          sent += 1;
          handlersRef.current.onSynced(entry);
        }
        if (sent > 0) handlersRef.current.onRecordFlushed(recordId);
      }
      setConnectionLost(false);
    } finally {
      flushing.current = false;
      setSyncing(false);
      await refresh();
    }
  }, [ownerId, refresh]);

  // A score queued during a flush is sent right after it, not 15 s later.
  const flushAgain = useCallback(() => {
    if (again.current && !lostRef.current) flush();
  }, [flush]);
  useEffect(() => {
    if (!syncing) flushAgain();
  }, [syncing, flushAgain]);

  // Send anything left from an earlier visit as soon as the page opens.
  useEffect(() => {
    flush();
  }, [flush]);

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
   * Keep a score for sending later. `lost` says the connection is down;
   * otherwise the score is only waiting behind older queued ones and is sent
   * straight away. False if it could not be stored.
   */
  const enqueue = useCallback(
    async (
      entry: Omit<QueuedScore, "key" | "queuedAt" | "ownerId">,
      { lost }: { lost: boolean }
    ) => {
      if (!ownerId) return false;
      try {
        await queueScore({ ...entry, ownerId });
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

  /** A direct save of this cell succeeded; drop any older queued value. */
  const discardCell = useCallback(
    async (itemId: string, studentId: string) => {
      if (!ownerId) return;
      try {
        await discardQueuedCell(ownerId, itemId, studentId);
      } catch {
        return;
      }
      await refresh();
    },
    [ownerId, refresh]
  );

  const dismiss = useCallback(
    async (key: string) => {
      try {
        await dismissFailed(key);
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
    discardCell,
    dismiss,
    reportNetworkFailure: () => setConnectionLost(true),
  };
}
