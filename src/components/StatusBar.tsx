"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Database, ListOrdered, Loader2, LogOut, Moon, RefreshCw, Settings, Sun } from "lucide-react";
import { startSyncAll } from "@/app/sources/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/lib/use-theme";

export type DbStats = {
  transactions: number; periods: number; accounts: number; rules: number;
  lastImport: { source: string; file: string | null; at: number } | null;
  syncable: boolean;
  /** Only render a way out when there is a session to end. */
  signedIn: boolean;
};

/** Makes the state of the system visible: what is in the database, and whether
 *  any of it came from transactions rather than hand-entered aggregates. */
export function StatusBar({ stats }: { stats: DbStats }) {
  const { theme, toggle } = useTheme();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);

  const refresh = () => start(async () => {
    /* A JOB, NOT A WAIT: this answers when the pulls are claimed, and the job
       feed in the app bar reports how they end. It used to block for all of them. */
    const r = await startSyncAll();
    setMsg(r.message);
    setTimeout(() => setMsg(null), 9000);
  });

  const ago = (t: number) => {
    const mins = Math.round((Date.now() / 1000 - t) / 60);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    if (mins < 1440) return `${Math.round(mins / 60)}h ago`;
    return `${Math.round(mins / 1440)}d ago`;
  };
  return (
    <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-surface-2 px-3.5 py-2.5">
      <Database className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 text-[12.5px] text-muted-foreground">
        <span className="font-medium text-foreground">{stats.periods}</span> periods ·{" "}
        <span className="font-medium text-foreground">{stats.accounts}</span> accounts ·{" "}
        <span className="font-medium text-foreground">{stats.transactions.toLocaleString()}</span>{" "}
        transactions
        {stats.transactions === 0 && (
          <Badge variant="outline" className="ml-2">aggregates only — no importer run yet</Badge>
        )}
        {stats.lastImport && (
          <span className="ml-2 text-muted-foreground/70">· synced {ago(stats.lastImport.at)}</span>
        )}
      </div>
      {stats.syncable && (
        <Button variant="outline" size="sm" disabled={pending} onClick={refresh}
          title="Fetch the latest transactions from every connected source">
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          {pending ? "Syncing…" : "Sync"}
        </Button>
      )}
      <Button variant="ghost" size="sm" asChild>
        <Link href="/transactions"><ListOrdered className="size-3.5" /> Transactions</Link>
      </Button>
      <Button variant="ghost" size="icon" asChild aria-label="Settings">
        <Link href="/settings"><Settings className="size-4" /></Link>
      </Button>
      <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle theme">
        {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </Button>
      {stats.signedIn && (
        // A plain link, not an onClick. /auth/logout is a full-page redirect
        // that clears the session cookie AND, where the provider allows, ends it
        // there too; a fetch would
        // follow the redirect in the background, leave the cookie in place,
        // and look like a logout that did nothing.
        //
        // Hidden entirely when the instance runs without a sign-in provider
        // (Auth0 or OIDC), because a logout button that cannot log you out is
        // worse than none.
        <Button variant="ghost" size="icon" asChild aria-label="Sign out" title="Sign out">
          <a href="/auth/logout"><LogOut className="size-4" /></a>
        </Button>
      )}

      {msg && (
        <p className="w-full pt-1 text-[11.5px] text-muted-foreground">{msg}</p>
      )}
    </div>
  );
}
