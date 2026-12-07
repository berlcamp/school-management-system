"use client";

import { useAppSelector } from "@/lib/redux/hook";
import { supabase } from "@/lib/supabase/client";
import { useEffect, useState } from "react";

/**
 * Menu pages a super admin has hidden for everyone (migration 244), as a set of
 * URLs. Read once and shared by the sidebar, the role dialog and
 * `MenuAccessGuard`; `refreshMenuVisibility()` drops the copy after a change.
 *
 * Unlike Role Permissions (232) this is read for the super admin too — their
 * sidebar keeps the link but marks it Hidden. A failed read hides nothing
 * rather than locking anyone out of their work.
 */

const EMPTY: ReadonlySet<string> = new Set();
let cached: Promise<ReadonlySet<string>> | null = null;
/** Last result, read synchronously so a later mount starts with it. */
let resolved: ReadonlySet<string> | null = null;
const CHANGED_EVENT = "sms:menu-visibility-changed";

function load(): Promise<ReadonlySet<string>> {
  if (!cached) {
    cached = (async () => {
      const { data, error } = await supabase
        .from("sms_menu_visibility")
        .select("item_key");
      if (error) {
        cached = null;
        throw error;
      }
      const set: ReadonlySet<string> = new Set(
        (data ?? []).map((row) => row.item_key as string),
      );
      resolved = set;
      return set;
    })();
  }
  return cached;
}

export function refreshMenuVisibility() {
  cached = null;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED_EVENT));
}

export async function setMenuItemHidden(
  url: string,
  hidden: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await supabase.rpc("menu_visibility_set", {
    p_item_key: url,
    p_hidden: hidden,
  });
  if (error) return { ok: false, error: error.message || "Could not change the menu item." };
  return { ok: true };
}

export function useMenuVisibility() {
  const user = useAppSelector((state) => state.user.user);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => resolved ?? EMPTY);
  const [loading, setLoading] = useState(() => resolved === null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(CHANGED_EVENT, bump);
    return () => window.removeEventListener(CHANGED_EVENT, bump);
  }, []);

  useEffect(() => {
    if (!user) return;
    let isMounted = true;
    load()
      .then((set) => {
        if (isMounted) setHidden(set);
      })
      .catch((error) => {
        console.error("Error loading menu visibility:", error);
        if (isMounted) setHidden(EMPTY);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, [user, version]);

  return { hidden, loading };
}
