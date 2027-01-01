"use client";
import { useState, useTransition } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { startSyncAll } from "@/app/sources/actions";
import { callAction } from "@/lib/call-action";
import { notifyJobsChanged } from "@/lib/job-events";
import { useFrameInfo } from "@/lib/frame-info";
import { Button } from "@/components/ui/button";

/**
 * Pull everything that is connected, and prices, now.
 *
 * ON SOURCES, NOT ON EVERY PAGE (ADR-0048). It was an unlabelled arrow in a bar across
 * the app, where it read as "reload this page". Sources is the page that says how old
 * the data is, so it is the page where doing something about it belongs, in a word.
 *
 * NOTHING WHEN NOTHING CAN BE SYNCED. A reader whose accounts all arrive by file has no
 * use for a button that would answer "nothing to do"; the Import tab beside it is
 * theirs.
 */
export function SyncButton() {
  const { syncable } = useFrameInfo();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  if (!syncable) return null;

  const sync = () => start(async () => {
    /* Starts jobs and returns at once — the pull itself outlives this
       request, so there is nothing here to wait for. The message is the
       acknowledgement; JobStatus reports what happens next. */
    const r = await callAction(startSyncAll);
    setMsg(r.kind === "done" ? r.value.message : r.message);
    notifyJobsChanged();
    setTimeout(() => setMsg(null), 9000);
  });

  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      <span role="status" className="text-sm text-muted-foreground empty:absolute">{msg}</span>
      <Button variant="outline" onClick={sync} disabled={pending}
        aria-label="Sync connected sources and prices">
        {pending
          ? <Loader2 className="animate-spin" aria-hidden />
          : <RefreshCw aria-hidden />}
        Sync now
      </Button>
    </div>
  );
}
