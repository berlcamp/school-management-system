"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/lib/supabase/client";
import {
  ShsCatalogue,
  ShsStrandRow,
  ShsTrackRow,
  codeFromLabel,
} from "@/lib/utils/shsCatalogue";
import { ArrowDown, ArrowUp, Loader2, Plus } from "lucide-react";
import { useState } from "react";
import toast from "react-hot-toast";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalogue: ShsCatalogue;
  /** Re-read the list after a change. */
  onChanged: () => Promise<void> | void;
  /** True while migration 241 is not applied: the list cannot be edited. */
  readOnly?: boolean;
}

const byOrder = <T extends { sort_order: number; label: string }>(a: T, b: T) =>
  a.sort_order - b.sort_order || a.label.localeCompare(b.label);

/**
 * The division office's editor for SHS tracks and strands (migration 241).
 *
 * A code is made from the label when a row is added and never changes after
 * (sections and submitted reports store it). Rows are retired, never deleted,
 * so figures already submitted against a strand keep their label.
 */
export function ShsCatalogueDialog({
  open,
  onOpenChange,
  catalogue,
  onChanged,
  readOnly = false,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [newTrack, setNewTrack] = useState("");
  const [newStrand, setNewStrand] = useState<Record<string, string>>({});

  const tracks = [...catalogue.tracks].sort(byOrder);
  const strandsOf = (code: string) =>
    catalogue.strands.filter((s) => s.track_code === code).sort(byOrder);

  const run = async (
    action: () => PromiseLike<{ error: { message: string } | null }>,
    success?: string
  ) => {
    setBusy(true);
    const { error } = await action();
    setBusy(false);
    if (error) {
      toast.error(error.message);
      await onChanged();
      return false;
    }
    if (success) toast.success(success);
    await onChanged();
    return true;
  };

  const updateTrack = (code: string, patch: Partial<ShsTrackRow>) =>
    run(() => supabase.from("sms_shs_tracks").update(patch).eq("code", code));

  const updateStrand = (code: string, patch: Partial<ShsStrandRow>) =>
    run(() => supabase.from("sms_shs_strands").update(patch).eq("code", code));

  const addTrack = async () => {
    const label = newTrack.trim();
    if (!label) return;
    if (tracks.some((t) => t.label.toLowerCase() === label.toLowerCase())) {
      toast.error(`There is already a track named "${label}".`);
      return;
    }
    const code = codeFromLabel(label, catalogue.tracks.map((t) => t.code));
    const sort_order = Math.max(0, ...tracks.map((t) => t.sort_order)) + 1;
    if (
      await run(
        () => supabase.from("sms_shs_tracks").insert({ code, label, sort_order }),
        `Track "${label}" added.`
      )
    ) {
      setNewTrack("");
    }
  };

  const addStrand = async (trackCode: string) => {
    const label = (newStrand[trackCode] ?? "").trim();
    if (!label) return;
    if (catalogue.strands.some((s) => s.label.toLowerCase() === label.toLowerCase())) {
      toast.error(`There is already a strand named "${label}".`);
      return;
    }
    const code = codeFromLabel(label, catalogue.strands.map((s) => s.code));
    const siblings = strandsOf(trackCode);
    const sort_order = Math.max(0, ...siblings.map((s) => s.sort_order)) + 1;
    if (
      await run(
        () =>
          supabase
            .from("sms_shs_strands")
            .insert({ code, track_code: trackCode, label, sort_order }),
        `Strand "${label}" added.`
      )
    ) {
      setNewStrand((prev) => ({ ...prev, [trackCode]: "" }));
    }
  };

  /** Swap a row with its neighbour by renumbering the whole list 1…n. */
  const move = async <T extends { code: string; sort_order: number; label: string }>(
    list: T[],
    index: number,
    dir: -1 | 1,
    table: "sms_shs_tracks" | "sms_shs_strands"
  ) => {
    const target = index + dir;
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    setBusy(true);
    const results = await Promise.all(
      next
        .map((row, i) => ({ row, order: i + 1 }))
        .filter(({ row, order }) => row.sort_order !== order)
        .map(({ row, order }) =>
          supabase.from(table).update({ sort_order: order }).eq("code", row.code)
        )
    );
    setBusy(false);
    const failed = results.find((r) => r.error);
    if (failed?.error) toast.error(failed.error.message);
    await onChanged();
  };

  /** Save a label when the field is left, if it changed and is not blank. */
  const commitLabel = (
    current: string,
    value: string,
    save: (label: string) => void,
    reset: () => void
  ) => {
    const label = value.trim();
    if (label === current) return;
    if (!label) {
      toast.error("A name cannot be blank.");
      reset();
      return;
    }
    save(label);
  };

  const disabled = busy || readOnly;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>SHS tracks &amp; strands</DialogTitle>
          <DialogDescription>
            The list every school fills in on its Track &amp; Strand form and
            picks from on its SHS sections. Turn a track or strand off to retire
            it: it stays on reports already submitted, but schools can no
            longer choose it.
          </DialogDescription>
        </DialogHeader>

        {readOnly && (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Editing needs database migration 241, which has not been applied
            yet. The list below is the built-in one.
          </p>
        )}

        <div className="space-y-4">
          {tracks.map((track, ti) => {
            const strands = strandsOf(track.code);
            return (
              <div
                key={track.code}
                className={`rounded-md border p-3 space-y-2 ${
                  track.is_active ? "" : "bg-muted/40"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Input
                    key={`${track.code}-${track.label}`}
                    aria-label={`Track name ${track.label}`}
                    defaultValue={track.label}
                    className="h-9 font-semibold"
                    disabled={disabled}
                    onBlur={(e) => {
                      const input = e.currentTarget;
                      commitLabel(
                        track.label,
                        input.value,
                        (label) => updateTrack(track.code, { label }),
                        () => (input.value = track.label)
                      );
                    }}
                  />
                  {!track.is_active && <Badge variant="outline">Retired</Badge>}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0"
                    aria-label={`Move ${track.label} up`}
                    disabled={disabled || ti === 0}
                    onClick={() => move(tracks, ti, -1, "sms_shs_tracks")}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0"
                    aria-label={`Move ${track.label} down`}
                    disabled={disabled || ti === tracks.length - 1}
                    onClick={() => move(tracks, ti, 1, "sms_shs_tracks")}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Switch
                    aria-label={`${track.label} track in use`}
                    checked={track.is_active}
                    disabled={disabled}
                    onCheckedChange={(on) =>
                      updateTrack(track.code, { is_active: on })
                    }
                  />
                </div>

                <div className="space-y-1.5 pl-4">
                  {strands.map((strand, si) => (
                    <div key={strand.code} className="flex items-center gap-2">
                      <Input
                        key={`${strand.code}-${strand.label}`}
                        aria-label={`Strand name ${strand.label}`}
                        defaultValue={strand.label}
                        className="h-8 text-sm"
                        disabled={disabled}
                        onBlur={(e) => {
                          const input = e.currentTarget;
                          commitLabel(
                            strand.label,
                            input.value,
                            (label) => updateStrand(strand.code, { label }),
                            () => (input.value = strand.label)
                          );
                        }}
                      />
                      <Select
                        value={strand.track_code}
                        disabled={disabled}
                        onValueChange={(trackCode) =>
                          updateStrand(strand.code, {
                            track_code: trackCode,
                            sort_order:
                              Math.max(
                                0,
                                ...strandsOf(trackCode).map((s) => s.sort_order)
                              ) + 1,
                          })
                        }
                      >
                        <SelectTrigger
                          className="h-8 w-[150px] text-xs"
                          aria-label={`Track of ${strand.label}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {tracks.map((t) => (
                            <SelectItem key={t.code} value={t.code}>
                              {t.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {!strand.is_active && (
                        <Badge variant="outline" className="text-[10px]">
                          Retired
                        </Badge>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 w-7 p-0"
                        aria-label={`Move ${strand.label} up`}
                        disabled={disabled || si === 0}
                        onClick={() => move(strands, si, -1, "sms_shs_strands")}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 w-7 p-0"
                        aria-label={`Move ${strand.label} down`}
                        disabled={disabled || si === strands.length - 1}
                        onClick={() => move(strands, si, 1, "sms_shs_strands")}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Switch
                        aria-label={`${strand.label} strand in use`}
                        checked={strand.is_active}
                        disabled={disabled}
                        onCheckedChange={(on) =>
                          updateStrand(strand.code, { is_active: on })
                        }
                      />
                    </div>
                  ))}
                  {strands.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      No strands yet. A track appears on the schools&apos; form
                      once it has a strand.
                    </p>
                  )}
                  <div className="flex items-center gap-2 pt-1">
                    <Input
                      placeholder="New strand name"
                      aria-label={`New strand in ${track.label}`}
                      className="h-8 text-sm"
                      value={newStrand[track.code] ?? ""}
                      disabled={disabled}
                      onChange={(e) =>
                        setNewStrand((prev) => ({
                          ...prev,
                          [track.code]: e.target.value,
                        }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") addStrand(track.code);
                      }}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={disabled || !(newStrand[track.code] ?? "").trim()}
                      onClick={() => addStrand(track.code)}
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" /> Add strand
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}

          <div className="flex items-center gap-2 border-t pt-3">
            <Input
              placeholder="New track name"
              aria-label="New track name"
              className="h-9"
              value={newTrack}
              disabled={disabled}
              onChange={(e) => setNewTrack(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addTrack();
              }}
            />
            <Button
              size="sm"
              disabled={disabled || !newTrack.trim()}
              onClick={addTrack}
            >
              <Plus className="mr-1 h-4 w-4" /> Add track
            </Button>
            {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
