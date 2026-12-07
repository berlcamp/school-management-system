"use client";

/**
 * Sidebar Menu (migration 244) — super admin only.
 *
 * One switch per menu page: off hides the link from every role's sidebar and
 * refuses the page, on top of Role Permissions (232), which narrows menus per
 * staff type. The super admin still sees a hidden link, marked Hidden, so it
 * can be found again. Home, the Help Desk and the super admin's own pages are
 * not offered. Menu and page only — what each role may read or write in the
 * database is unchanged.
 */

import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  refreshMenuVisibility,
  setMenuItemHidden,
  useMenuVisibility,
} from "@/hooks/useMenuVisibility";
import { menuCatalogue } from "@/lib/nav/buildNavSections";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import toast from "react-hot-toast";

/** One section of Division Office → Module Settings (`#sidebar-menu`). */
export function MenuVisibilitySettings() {
  const { hidden, loading } = useMenuVisibility();
  const [saving, setSaving] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, ReturnType<typeof menuCatalogue>>();
    for (const item of menuCatalogue()) {
      if (q && !item.title.toLowerCase().includes(q) && !item.url.toLowerCase().includes(q)) {
        continue;
      }
      const label = item.section || "Menu";
      map.set(label, [...(map.get(label) ?? []), item]);
    }
    return [...map.entries()];
  }, [query]);

  const toggle = async (url: string, title: string, show: boolean) => {
    setSaving(url);
    const result = await setMenuItemHidden(url, !show);
    setSaving(null);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    refreshMenuVisibility();
    toast.success(show ? `${title} shown in the menu` : `${title} hidden for everyone`);
  };

  return (
    <section id="sidebar-menu" className="scroll-mt-20 space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Sidebar Menu</CardTitle>
          <CardDescription>
            Turn a menu item off to hide it from every user&apos;s sidebar and close its page,
            whatever their role. You still see it, marked hidden. To change the menu of one staff
            type only, use{" "}
            <Link href="/division/permissions" className="underline">
              Role Permissions
            </Link>
            . Records are not changed either way.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <Input
              type="search"
              placeholder="Search menu items…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="max-w-xs"
              aria-label="Search menu items"
            />
            <span className="text-sm text-muted-foreground">
              {loading ? "Loading…" : `${hidden.size} hidden`}
            </span>
          </div>

          {groups.length === 0 && (
            <p className="text-sm text-muted-foreground">No menu item matches.</p>
          )}

          {groups.map(([label, items]) => (
            <div key={label} className="space-y-1">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                {label}
              </h3>
              <ul className="divide-y rounded-lg border">
                {items.map((item) => {
                  const shown = !hidden.has(item.url);
                  const id = `menu-visible-${item.url}`;
                  return (
                    <li key={item.url} className="flex items-center justify-between gap-4 px-3 py-2">
                      <label htmlFor={id} className="flex min-w-0 items-center gap-2 text-sm">
                        <item.icon className="h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
                        <span className={shown ? "text-gray-900" : "text-gray-400 line-through"}>
                          {item.title}
                        </span>
                        <span className="truncate text-xs text-gray-400">{item.url}</span>
                      </label>
                      <div className="flex items-center gap-2">
                        {saving === item.url && (
                          <Loader2 className="h-4 w-4 animate-spin text-gray-500" aria-label="Saving" />
                        )}
                        <Switch
                          id={id}
                          checked={shown}
                          disabled={loading || saving !== null}
                          onCheckedChange={(on) => void toggle(item.url, item.title, on)}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </CardContent>
      </Card>
    </section>
  );
}
