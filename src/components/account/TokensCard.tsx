"use client";
import { useState, useTransition } from "react";
import { KeyRound, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { inputClass } from "@/components/ui/field";
import { Callout, Empty, ExpandableRow, Section } from "@/components/ui/section";
import { TONE_TEXT, type Tone } from "@/components/ui/tone";
import { Segmented } from "@/components/ui/view-switch";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useRefresh } from "@/lib/use-refresh";
import {
  createAccessToken, revokeAccessToken, type TokenRow,
} from "@/app/account/tokens/actions";
import { said, SaidLine, type Said } from "./Said";

/* ---------------------------------------------------------------------------
   Personal Access Tokens (ADR-0010). A token is a credential the reader hands to
   an agent or a script; it acts as them, within the Permissions ticked here.

   THE SECRET IS HELD IN COMPONENT STATE AND NOWHERE ELSE. It comes back from the
   create action once, is shown in a Callout, and is dropped when dismissed or
   the page is left — the server keeps only its hash, so there is nothing to
   fetch it from later, and this card says so rather than leave a reader hunting.

   THE LIST LEADS, AND THE FORM IS OPENED ON PURPOSE. The first version put the
   form above a table and the table showed full DataTable chrome (a filter box,
   "0 rows", six headers) for "No tokens yet". Tokens are few and made rarely, so
   they are rows of the shared ExpandableRow, and creating one is an inline form
   opened from a button, as "Add an account by hand" does.

   ACCESS IS A CHOICE BEFORE IT IS A GRID. `khipu.read` covers the common case and
   is the default; finer Permissions are behind "Choose…", as a resource-by-
   access grid rather than a disclosure placed after the button that commits.
   Write does NOT include read in the service (`operation.ts` holds a Permission
   or `khipu.read`, nothing else), so the grid says so instead of ticking boxes
   the reader did not tick.

   EXPIRY IS A CHOICE OF FOUR, and none is "never": the service refuses it too,
   but a control that offers it would invite the request.

   DATES ARE RELATIVE ON THE ROW and absolute in the tooltip: "in 3 months" is
   what a reader acts on, and the exact day stays one hover away for comparing.
--------------------------------------------------------------------------- */

const EXPIRIES = [
  { key: "30", label: "30 days" }, { key: "90", label: "90 days" },
  { key: "180", label: "180 days" }, { key: "365", label: "1 year" },
] as const;

const ACCESS = [
  { key: "read", label: "Read everything" },
  { key: "choose", label: "Choose…" },
] as const;

/** Plain words for the resource families, which are identifiers in the service. */
const RESOURCE_LABEL: Record<string, string> = {
  transactions: "Transactions", categories: "Categories", rules: "Rules", accounts: "Accounts",
  portfolio: "Portfolio", property: "Property", equity: "Equity", subscriptions: "Subscriptions",
  goals: "Goals", budgets: "Budgets", imports: "Imports", sources: "Sources",
  jobs: "Background jobs", ai: "AI", profile: "Profile",
};
const labelOf = (r: string) => RESOURCE_LABEL[r] ?? r;

const list = (xs: string[]) =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** "Reads everything", "Reads everything, writes rules and categories", "N permissions". */
function summarise(permissions: string[]): string {
  const all = permissions.includes("khipu.read");
  const writes = permissions
    .filter((p) => p.endsWith(".write")).map((p) => p.split(".")[1]!.toLowerCase());
  const reads = permissions.filter((p) => p.endsWith(".read") && p !== "khipu.read");
  if (all && !reads.length && !writes.length) return "Reads everything";
  if (all && !reads.length && writes.length <= 3) return `Reads everything, writes ${list(writes)}`;
  return `${permissions.length} permission${permissions.length === 1 ? "" : "s"}`;
}

const DAY_MS = 86_400_000;

/** Whole days from today (UTC, matching how the server cut the ISO day) to `iso`. */
function daysFromToday(iso: string): number {
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  return Math.round((Date.parse(iso) - today) / DAY_MS);
}

function relative(iso: string): string {
  const d = daysFromToday(iso);
  const n = Math.abs(d);
  if (d === 0) return "today";
  if (n === 1) return d > 0 ? "tomorrow" : "yesterday";
  const span = n <= 120 ? `${n} days` : n < 730 ? `${Math.round(n / 30)} months` : `${Math.round(n / 365)} years`;
  return d > 0 ? `in ${span}` : `${span} ago`;
}

/** A relative date whose exact day is in the tooltip, in the reader's spelling. */
function Rel({ iso, fallback }: { iso: string | null; fallback?: string }) {
  const format = useDateFormat();
  if (!iso) return <>{fallback ?? "—"}</>;
  return <time dateTime={iso} title={formatDate(iso, format)}>{relative(iso)}</time>;
}

function status(t: TokenRow): { label: string; tone: Tone } {
  if (t.revoked) return { label: "revoked", tone: "muted" };
  if (t.expired) return { label: "expired", tone: "warn" };
  return { label: "active", tone: "pos" };
}

const COLS = "grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] md:grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_minmax(0,1fr)_3.25rem_3.25rem]";

export function TokensCard({ tokens, resources }: { tokens: TokenRow[]; resources: readonly string[] }) {
  const refresh = useRefresh();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [days, setDays] = useState<string>("90");
  const [access, setAccess] = useState<"read" | "choose">("read");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState<Said>(null);

  const toggle = (p: string) => setChosen((g) => {
    const next = new Set(g);
    if (next.has(p)) next.delete(p); else next.add(p);
    return next;
  });

  const permissions = access === "read" ? ["khipu.read"] : [...chosen];
  const missing = !name.trim()
    ? "Name the token to create it."
    : permissions.length === 0 ? "Tick at least one permission." : null;

  const close = () => {
    setAdding(false); setName(""); setDays("90"); setAccess("read"); setChosen(new Set());
  };

  const create = () => start(async () => {
    const r = await createAccessToken(name, permissions, Number(days));
    if (r.ok) {
      setSecret(r.secret); setCopied(false); setMsg(null); close(); refresh();
    } else {
      setMsg(said(r));
    }
  });

  const revoke = (id: string) => start(async () => {
    const r = await revokeAccessToken(id);
    setMsg(said(r));
    if (r.ok) refresh();
  });

  const opener = (
    <Button size="sm" variant="secondary" disabled={pending} onClick={() => { setAdding(true); setMsg(null); }}>
      <Plus className="size-3.5" /> Create a token
    </Button>
  );

  return (
    <Section
      icon={KeyRound}
      title="Access tokens"
      description="For an agent or a script. A token acts as you, within the permissions you give it."
      actions={tokens.length > 0 && !adding ? opener : undefined}
    >
      {secret && (
        <Callout variant="warn" defaultOpen title="Copy this token now. It is shown once.">
          <div className="flex flex-col gap-2">
            <code
              className="break-all rounded-md border border-border bg-background px-2.5 py-2 font-mono text-[12px] text-foreground select-all"
              data-testid="new-token-secret"
            >{secret}</code>
            <div className="flex gap-2">
              <Button
                size="sm" variant="secondary"
                onClick={() => { void navigator.clipboard?.writeText(secret); setCopied(true); }}
              >
                {copied ? "Copied" : "Copy"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSecret(null)}>Done</Button>
            </div>
          </div>
        </Callout>
      )}

      {adding && (
        <div className="flex flex-col gap-4 rounded-xl bg-surface-2 p-3.5">
          <label className="flex max-w-sm flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">Name</span>
            <input
              autoFocus aria-label="Token name" value={name} onChange={(e) => setName(e.target.value)}
              placeholder="Claude Desktop" maxLength={80} disabled={pending} className={inputClass}
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-muted-foreground">Access</span>
            <Segmented
              label="Access" options={ACCESS} value={access} onChange={setAccess} disabled={pending}
            />
            {access === "choose" && (
              <div className="mt-1 flex flex-col gap-2">
                <div className={cn("grid max-w-2xl items-center gap-x-3 gap-y-1 text-[12.5px]", COLS)}>
                  {[0, 1].map((col) => (
                    <div
                      key={col}
                      className={cn("col-span-3 grid grid-cols-subgrid text-[11px] text-muted-foreground",
                        col === 1 && "max-md:hidden")}
                    >
                      <span>Resource</span><span>Read</span><span>Write</span>
                    </div>
                  ))}
                  {resources.map((r) => (
                    <div key={r} className="col-span-3 grid grid-cols-subgrid items-center">
                      <span>{labelOf(r)}</span>
                      {(["read", "write"] as const).map((a) => {
                        const p = `khipu.${r}.${a}`;
                        return (
                          <input
                            key={p} type="checkbox" checked={chosen.has(p)} disabled={pending}
                            aria-label={`${labelOf(r)} ${a}`} onChange={() => toggle(p)}
                            className="size-3.5"
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>
                <p className="text-[11.5px] text-muted-foreground">Write does not include read.</p>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-muted-foreground">Expires after</span>
            <Segmented
              label="Expires after" options={EXPIRIES} value={days} onChange={setDays} disabled={pending}
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {missing && <span className="mr-auto text-[12px] text-muted-foreground">{missing}</span>}
            <Button size="sm" variant="ghost" disabled={pending} onClick={close}>Cancel</Button>
            <Button size="sm" disabled={pending || missing !== null} onClick={create}>Create token</Button>
          </div>
        </div>
      )}

      <SaidLine say={msg} />

      {tokens.length === 0 ? (
        !adding && (
          <Empty>
            <p>No tokens yet. Create one to let an agent or a script act as you.</p>
            <div className="mt-4">{opener}</div>
          </Empty>
        )
      ) : (
        <div className="flex flex-col gap-2">
          {tokens.map((t) => {
            const st = status(t);
            const live = !t.revoked && !t.expired;
            return (
              <ExpandableRow
                key={t.id} testId={`token-${t.name}`}
                open={openId === t.id} onToggle={() => setOpenId(openId === t.id ? null : t.id)}
                title={
                  <span className="flex flex-wrap items-baseline gap-2">
                    <span className={cn(!live && "text-muted-foreground")}>{t.name}</span>
                    <span className="font-mono text-[11px] font-normal text-muted-foreground">{t.prefix}…</span>
                  </span>
                }
                summary={
                  <>
                    <span className={cn("font-medium", TONE_TEXT[st.tone])}>{st.label}</span> ·{" "}
                    {summarise(t.permissions)} · Expires <Rel iso={t.expiresOn} /> · Last used{" "}
                    <Rel iso={t.lastUsedOn} fallback="never" />
                  </>
                }
                actions={!t.revoked && (
                  <Button
                    size="xs" variant="ghost" disabled={pending}
                    aria-label={`Revoke ${t.name}`} onClick={() => revoke(t.id)}
                  >Revoke</Button>
                )}
              >
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] text-muted-foreground">Permissions</span>
                  <ul className="flex flex-wrap gap-1.5">
                    {t.permissions.map((p) => (
                      <li key={p} className="rounded-md bg-background px-1.5 py-0.5 font-mono text-[11px]">{p}</li>
                    ))}
                  </ul>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] text-muted-foreground">Recent changes</span>
                  {t.changes.length === 0 ? (
                    <span className="text-[12px] text-muted-foreground">None. This token has not changed anything.</span>
                  ) : (
                    <ul className="flex flex-col gap-0.5 font-mono text-[11.5px]">
                      {t.changes.map((c, i) => (
                        <li key={i}>
                          <Dt iso={c.on} /> {c.operation}{c.target ? ` ${c.target}` : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground">Created <Dt iso={t.createdOn} /></span>
              </ExpandableRow>
            );
          })}
        </div>
      )}
    </Section>
  );
}
