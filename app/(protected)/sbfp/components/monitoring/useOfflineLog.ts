"use client";

import { useUpsertQueue } from "@/hooks/useUpsertQueue";
import { isNetworkError } from "@/lib/offline/db";
import { logQueueEntry } from "@/lib/sbfp/offline";
import { logRow, logsSupportClientRef, type SbfpLogTable } from "@/lib/sbfp/queries";
import { useAppSelector } from "@/lib/redux/hook";
import { useEffect, useState } from "react";
import toast from "react-hot-toast";

interface SaveArgs {
  /** True for a new entry; an edit to one already sent needs the connection. */
  isNew: boolean;
  /** The entry's stored columns (e.g. `kitchenLogPayload(input)`). */
  payload: Record<string, unknown>;
  /** The online save, given the device-made `client_ref` for a new entry. */
  send: (clientRef?: string) => Promise<void>;
  /** How the entry is named while it waits, e.g. "Kitchen log, Dec 1 08:30". */
  label: string;
}

/**
 * Offline filing for one monitoring tool (migration 242). A new entry carries
 * a device-made `client_ref`; when it cannot be sent it is kept on this device
 * and sent later as insert-if-absent, so it is never filed twice. Until 242 is
 * applied (no `client_ref` column) entries are saved online only, as before.
 */
export function useOfflineLog(
  table: SbfpLogTable,
  programId: string,
  reload: () => Promise<void> | void,
) {
  const ownerId = useAppSelector((state) => state.user.user?.id) ?? null;
  const queue = useUpsertQueue(ownerId, table, {
    // An entry sent from the queue now exists on the server: list it.
    onSynced: () => void reload(),
    onRefused: (_entry, message) =>
      toast.error(`An entry kept offline was not saved: ${message}`),
  });
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    let active = true;
    logsSupportClientRef(table).then((ok) => {
      if (active) setSupported(ok);
    });
    return () => {
      active = false;
    };
  }, [table]);

  const save = async ({ isNew, payload, send, label }: SaveArgs): Promise<"saved" | "queued"> => {
    if (!isNew || !supported) {
      try {
        await send();
        return "saved";
      } catch (err) {
        if (isNetworkError(err as { code?: string; message?: string })) {
          throw new Error(
            isNew
              ? "You are offline, and this tool cannot keep entries offline yet. The entry was not saved."
              : "You are offline. Editing an entry already sent needs a connection.",
          );
        }
        throw err;
      }
    }
    const clientRef = crypto.randomUUID();
    const keep = async (): Promise<"queued"> => {
      const ok = await queue.enqueue(
        [logQueueEntry(table, programId, logRow(programId, payload, clientRef), clientRef, label)],
        { lost: true },
      );
      if (!ok) throw new Error("This browser cannot keep entries offline. The entry was not saved.");
      return "queued";
    };
    if (queue.offline) return keep();
    try {
      await send(clientRef);
      return "saved";
    } catch (err) {
      if (isNetworkError(err as { code?: string; message?: string })) return keep();
      throw err;
    }
  };

  const pending = queue.queued.filter((q) => q.scope === programId);
  const failed = queue.failed.filter((f) => f.scope === programId);
  return { queue, save, pending, failed, supported };
}

export const QUEUED_MESSAGE =
  "You are offline: the entry is kept on this device and sent when the connection returns";
