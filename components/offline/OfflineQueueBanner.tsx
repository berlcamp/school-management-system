"use client";

import type { useUpsertQueue } from "@/hooks/useUpsertQueue";
import type { FailedUpsert } from "@/lib/offline/upsertQueue";
import { Loader2, WifiOff } from "lucide-react";

type Queue = ReturnType<typeof useUpsertQueue>;

interface Props {
  queue: Queue;
  /** Changes waiting on this screen (may be fewer than the whole queue). */
  pendingHere: number;
  /** Singular / plural noun for a waiting change, e.g. ["code", "codes"]. */
  noun: [string, string];
  /** Whether this user can make changes here; the offline note says so. */
  canEdit: boolean;
  /** What the person may still do offline, e.g. "Keep encoding codes". */
  offlineHint: string;
  /** Refused changes to list here, and how to name one of them. */
  failed?: FailedUpsert[];
  describeFailed?: (f: FailedUpsert) => string;
  /** Names of the waiting changes, listed when each is a whole entry. */
  pendingList?: string[];
}

/**
 * The offline state of one queue (hooks/useUpsertQueue.ts): "you are offline",
 * "sending N changes", and changes the database refused, each dismissible.
 */
export function OfflineQueueBanner({
  queue,
  pendingHere,
  noun,
  canEdit,
  offlineHint,
  failed = queue.failed,
  describeFailed = (f) => f.label,
  pendingList = [],
}: Props) {
  const word = (n: number) => (n === 1 ? noun[0] : noun[1]);
  return (
    <>
      {canEdit && queue.offline && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <strong>You are offline.</strong>{" "}
            {queue.storageOk
              ? `${offlineHint}: changes are kept on this device and sent automatically when the connection returns. Do not clear this browser's data before they are sent.`
              : "This browser cannot keep changes offline (its storage is blocked), so changes made now will not be saved. Wait for the connection to return."}
            {pendingHere > 0 && (
              <>
                {" "}
                <strong>
                  {pendingHere} {word(pendingHere)}
                </strong>{" "}
                waiting to be sent.
              </>
            )}
          </span>
        </div>
      )}
      {!queue.offline && queue.queued.length > 0 && (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          Sending {queue.queued.length} {word(queue.queued.length)} kept while
          offline…
        </div>
      )}
      {pendingList.length > 0 && (
        <ul className="list-disc space-y-0.5 rounded-md border border-dashed border-amber-300 px-3 py-2 pl-7 text-xs text-amber-900">
          {pendingList.map((label, i) => (
            <li key={i}>{label} — kept on this device, not yet sent</li>
          ))}
        </ul>
      )}
      {failed.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
          <p className="font-semibold">
            {failed.length} {word(failed.length)} kept offline could not be
            saved. Enter {failed.length === 1 ? "it" : "them"} again if still
            needed.
          </p>
          {failed.map((f) => (
            <div key={f.key} className="flex items-center gap-2">
              <span>
                {describeFailed(f)} — {f.message}
              </span>
              <button
                type="button"
                className="ml-auto underline"
                onClick={() => queue.dismiss(f.key)}
              >
                Dismiss
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
