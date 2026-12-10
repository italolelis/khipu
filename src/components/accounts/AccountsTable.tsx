"use client";
import { Fragment, useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  createManualAccount, deleteAccount, previewDeleteAccount, updateAccount,
} from "@/app/accounts/actions";
import { Money } from "@/components/ui/money";
import { cn } from "@/lib/utils";
import { Dt } from "@/components/ui/date-text";
import type { AccountOverview } from "@/lib/accounts";
import type { CurrencyOption } from "@/lib/money/currency";
import { ACCOUNT_KINDS, ACCOUNT_KIND_LABEL } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   The accounts, and where each one came from.

   THESE APPEARED WITHOUT ANYONE CREATING THEM, named by whatever the bank
   called them, and there was nowhere to see the list. The name alone is not
   enough to identify one — four are bunq sub-accounts called Main, USD,
   Emergency Funds and Food and Drinks — so they are grouped by institution and
   every row says how its data arrives.

   ORIGIN IS NOT DECORATION. It decides what is safe to do:

     · SYNCS   — a rename lasts until the next sync writes the bank's name
                 back. Deleting it brings it back, empty, on the next sync.
     · CSV     — only changes when you upload a file, so it can be months stale
                 while looking perfectly current. The last-activity date is the
                 only way to see that, so it is on every row.
     · BY HAND — nothing will ever correct it and nothing will bring it back.

   The kind is editable because it is not cosmetic: `brokerage` and `pension`
   are what make a transfer into an account count as saving rather than as
   movement. Getting one wrong moves the savings rate, which is exactly the bug
   that hid a monthly savings plan for six months.
--------------------------------------------------------------------------- */

/* `ACCOUNT_KINDS`, never a list in this file — the same argument the currency
   note below makes. A component that owns its own copy of the vocabulary is a
   component that is wrong the day a kind is added, and it is wrong silently:
   the option simply is not offered. */
const KINDS = ACCOUNT_KINDS;

const ORIGIN: Record<string, { label: string; hint: string }> = {
  api: { label: "syncs", hint: "Updates when you sync. A rename may be overwritten." },
  csv: { label: "file import", hint: "Only changes when you upload a file." },
  manual: { label: "by hand", hint: "Yours alone — nothing syncs or corrects it." },
};

/* WHICH account, not only its name. Two rows can share one ("Girokonto" from a
   statement and from a bank connection), and a confirmation that names only the
   account let the wrong one be deleted (found in testing). */
type Pending = {
  id: string; name: string; transactions: number; origin: string;
  institution: string; externalId: string | null;
} | null;

export function AccountsTable({
  accounts, currencies, baseCurrency,
}: {
  accounts: AccountOverview[];
  /**
   * Built server-side from `Intl.supportedValuesOf("currency")` and the stored
   * rates — never a list in this file. A component that owns its own currency
   * array is a component that is wrong the day someone opens an account
   * somewhere nobody thought of.
   */
  currencies: CurrencyOption[];
  /** What the totals are in, so a row can say when it is not in that. */
  baseCurrency: string;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Pending>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", kind: "cash", currency: "EUR" });

  const grouped = accounts.reduce<Array<[string, AccountOverview[]]>>((acc, a) => {
    const hit = acc.find(([k]) => k === a.institutionLabel);
    if (hit) hit[1].push(a); else acc.push([a.institutionLabel, [a]]);
    return acc;
  }, []);

  const save = (id: string, patch: { name?: string; kind?: string; currency?: string }) =>
    start(async () => {
    const r = await updateAccount(id, patch);
    if (r.message) setMsg({ ok: r.ok, text: r.message });
  });

  const askDelete = (a: AccountOverview) => start(async () => {
    const impact = await previewDeleteAccount(a.id);
    if (!impact) { setMsg({ ok: false, text: "No such account." }); return; }
    setDeleteError(null);
    setConfirm({
      id: a.id, name: impact.name, transactions: impact.transactions, origin: impact.origin,
      institution: a.institutionLabel, externalId: a.externalId,
    });
  });

  const doDelete = () => start(async () => {
    if (!confirm) return;
    const r = await deleteAccount(confirm.id, confirm.transactions);
    /* A REFUSAL STAYS IN THE DIALOG. Closing it and printing the reason at the
       top of a long table put the answer a screen away from the question. */
    if (!r.ok) { setDeleteError(r.message); return; }
    setMsg({ ok: true, text: r.message });
    setConfirm(null);
  });

  const create = () => start(async () => {
    const r = await createManualAccount(draft.name, draft.kind, draft.currency);
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok) { setAdding(false); setDraft({ name: "", kind: "cash", currency: "EUR" }); }
  });

  /* EDITABLE, BUT NOT SHOUTING ABOUT IT.
   *
   * Every cell used to be a bordered control at rest: twelve name boxes,
   * twelve dropdowns and twelve badges, which is a wall of chrome with the
   * actual data hidden inside it. Nothing could be scanned because everything
   * had the same weight — the six-equal-tiles problem in table form.
   *
   * So a row reads as text and grows an edge when you reach for it. The
   * affordance costs a hover; the legibility is permanent. */
  const quiet = "w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 " +
    "text-[12.5px] hover:border-border focus:border-border focus:bg-background " +
    "focus:outline-none disabled:opacity-60";
  const field = "rounded-lg border border-border bg-background px-2 py-1 text-[12.5px]";

  return (
    <div className="flex flex-col gap-3">
      {msg && (
        <p className={cn("text-[12px]", msg.ok ? "text-[var(--pos)]" : "text-destructive")}>
          {msg.text}
        </p>
      )}

      {/* NO COLUMNS FOR NOTHING. Six headings over an empty body is a table
          claiming to show something, and it is what the reader met on a first
          run — the route says what an account is instead, and this still renders
          so the way to make one by hand does not disappear with the rows. */}
      {accounts.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="text-left text-[11.5px] font-medium text-muted-foreground">
                <th className="pb-1 font-medium">Account</th>
                {/* Padded like the cells under them, so the headings stop
                    running into each other as "KIND CURRENCY TRANSACTIONS". */}
                <th className="pb-1 pr-2 font-medium">Kind</th>
                <th className="pb-1 pr-2 font-medium">Currency</th>
                <th className="pb-1 pr-3 text-right font-medium">Transactions</th>
                <th className="pb-1 pr-3 text-right font-medium">Last activity</th>
                <th className="pb-1 pr-2 text-right font-medium">Balance</th>
                <th className="pb-1" />
              </tr>
            </thead>
            <tbody>
              {grouped.map(([institution, list]) => (
                <Fragment key={institution}>
                  <tr>
                    <td colSpan={7} className="pt-5 pb-1.5">
                      <div className="flex flex-wrap items-baseline gap-x-2 border-b border-border pb-1.5">
                        <span className="text-[12.5px] font-medium">{institution}</span>
                        {/* Provenance is stated ONCE, here. It used to also sit
                            on every row as a badge, which said the same thing
                            eight times under a heading that had just said it. */}
                        <span className="text-[11px] text-muted-foreground">
                          {ORIGIN[list[0]!.origin]?.label} — {ORIGIN[list[0]!.origin]?.hint}
                        </span>
                      </div>
                    </td>
                  </tr>
                  {list.map((a) => (
                    <tr key={a.id} className="group border-b border-border/40 align-middle">
                      <td className="py-0.5">
                        <input
                          defaultValue={a.name} disabled={pending}
                          aria-label={`Name of ${a.name}`} className={cn(quiet, "min-w-[10rem]")}
                          onBlur={(e) => {
                            if (e.target.value.trim() !== a.name) save(a.id, { name: e.target.value });
                          }}
                        />
                        {a.externalId && (
                          // The bank's own identifier, for mapping one of eight
                          // sub-accounts to a statement. Recessive: it is looked
                          // up occasionally and read never.
                          <div className="truncate px-1.5 pb-0.5 font-mono text-[11.5px] font-medium text-muted-foreground/60">
                            {a.externalId}
                          </div>
                        )}
                      </td>
                      <td className="py-0.5 pr-2">
                        <select
                          defaultValue={a.kind} disabled={pending}
                          aria-label={`Kind of ${a.name}`}
                          /* A MINIMUM WIDTH, because a select shrinks to fit the
                             column before the name input does, and at a narrow
                             width "Credit card" was clipped to "C". */
                          className={cn(quiet, "min-w-[6.5rem] cursor-pointer appearance-none text-muted-foreground")}
                          onChange={(e) => save(a.id, { kind: e.target.value })}
                        >
                          {KINDS.map((k) => <option key={k} value={k}>{ACCOUNT_KIND_LABEL[k]}</option>)}
                        </select>
                      </td>
                      <td className="py-0.5 pr-2">
                        <select
                          defaultValue={a.currency} disabled={pending}
                          aria-label={`Currency of ${a.name}`}
                          className={cn(quiet, "min-w-[4rem] cursor-pointer appearance-none text-muted-foreground")}
                          onChange={(e) => save(a.id, { currency: e.target.value })}
                        >
                          {currencies.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code}{c.convertible ? "" : " (no rate)"}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-0.5 pr-3 text-right tnum text-muted-foreground">
                        {a.transactions ? a.transactions.toLocaleString() : "—"}
                      </td>
                      {/* The staleness tell. A file-imported account looks exactly
                          as current as a synced one until you read this column. */}
                      <td className="py-0.5 pr-3 text-right tnum whitespace-nowrap text-muted-foreground">
                        <Dt iso={a.lastActivity} />
                      </td>
                      <td className="py-0.5 pr-2 text-right">
                        <div className="tnum">
                          {a.balance == null ? <span className="text-muted-foreground">—</span>
                            : <Money n={a.balance} currency={a.currency} />}
                        </div>
                        {/* A DASH SAYS WHY WHEN THE BANK SAID (#82): a balance withheld
                            because the bank sent no booked one names what it sent. */}
                        {a.balance == null && a.balanceWithheld && (
                          <div className="ml-auto max-w-[16rem] text-[10.5px] leading-snug text-muted-foreground">{a.balanceWithheld}</div>
                        )}
                        {/* THE FOREIGN-CURRENCY FLAG, where it is relevant: on
                            the figure itself. An account in another currency is
                            not wrong, but its number does not mean what the
                            totals mean, and saying so beside the amount is the
                            only place a reader will see it. */}
                        {/* NO BALANCE IS NOT THE SAME AS NO RATE, and saying the
                            wrong one is worse than saying nothing. This read "no
                            rate — left out of totals" for a dollar account that
                            had never been synced: the rate was fine, there was
                            simply no balance to convert. Amber, and false. */}
                        {a.currency !== baseCurrency && a.balance != null && (
                          <div className={cn(
                            "text-[10.5px] tnum",
                            a.baseBalance != null ? "text-muted-foreground" : "text-[var(--chart-4)]",
                          )}>
                            {a.baseBalance != null
                              ? <>≈ <Money n={a.baseBalance} currency={baseCurrency} /></>
                              : `no ${a.currency} rate — left out of totals`}
                          </div>
                        )}
                        {/* WHAT ELSE THE ACCOUNT HOLDS. The balance is cash, and
                            on an exchange that has spent its deposit it is ~€0 —
                            accurate, and read as a failed sync. Stated beside
                            it, never added to it: net worth already counts the
                            positions as holdings. */}
                        {a.positions && (
                          <div className="text-[10.5px] tnum whitespace-nowrap text-muted-foreground">
                            + <Money n={a.positions.value} currency={baseCurrency} /> in {a.positions.count}{" "}
                            {a.positions.count === 1 ? "position" : "positions"}
                          </div>
                        )}
                        {a.balanceAsOf && (
                          <div className="text-[11.5px] font-medium text-muted-foreground"><Dt iso={a.balanceAsOf} /></div>
                        )}
                        {/* WHOSE FIGURE IT IS, and it only ever says so for the
                            one that needs saying. A bank-reported balance is the
                            unmarked case because it is what a reader assumes and
                            what they can reconcile against; a summed one is a
                            claim Khipu is making, and the argument for deriving at
                            all was that it "would need to be explicit that a
                            derived balance is derived, since the current `—` at
                            least does not lie".

                            THE ISSUE NUMBER IS SPELT OUT rather than written with
                            a hash, because `react-hazards.test.ts` greps every
                            component for a colour literal and a three-digit
                            reference is indistinguishable from a hex shorthand.
                            Issue 114.

                            WITH WHAT IT WAS SUMMED FROM, because the figure is
                            only right if the rows reach the account's opening —
                            `lib/balances.ts` refuses when it can tell they do not,
                            and this is how a reader checks the case it cannot. The
                            same shape as `ui/stamp.tsx`: small print, provenance,
                            nothing actionable. */}
                        {a.balanceSource === "derived" && a.derivedFrom && (
                          <div className="text-[10.5px] leading-snug text-muted-foreground">
                            {/* "across X" IS NOT DECORATION. The count spans every
                                account of the institution — a cash pot split into
                                cash and depot is Khipu's split, not the bank's —
                                and it renders on ONE row, three columns from a
                                per-account transaction count. Without naming what
                                it spans, the same line showed "Transactions 458"
                                beside "summed from 626 rows": two counts of the
                                same thing, disagreeing, which is the one thing a
                                figure may not do here. */}
                            summed from {a.derivedFrom.rows.toLocaleString()} rows
                            across {a.derivedFrom.across} since {a.derivedFrom.from}
                          </div>
                        )}
                      </td>
                      <td className="py-0.5 text-right">
                        {/* Destructive, so it stays out of the way until the row
                            is under the cursor — and remains reachable by keyboard. */}
                        <Button
                          variant="ghost" size="icon" disabled={pending}
                          aria-label={`Delete ${a.name}`} onClick={() => askDelete(a)}
                          className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* A MODAL, CENTRED, NOT A CALLOUT BELOW THE TABLE. The callout rendered
          under every row, a screen or more from the bin that opened it on a page
          of eighteen accounts, so pressing delete looked like nothing happened;
          and it named the account only by its name, which two rows shared. It now
          says which bank and which number, and the impact comes first, always:
          deleting an account cascades to every transaction, balance and holding. */}
      {confirm && (
        <Dialog
          label={`Delete ${confirm.name}`}
          title={`Delete ${confirm.name}?`}
          description={
            <>{confirm.institution}{confirm.externalId && <> · <span className="font-mono">{confirm.externalId}</span></>}</>
          }
          error={deleteError}
          busy={pending}
          tone="destructive"
          submitLabel={confirm.transactions > 0
            ? `Delete it and ${confirm.transactions.toLocaleString()} transactions`
            : "Delete it"}
          busyLabel="Deleting…"
          onCancel={() => { setConfirm(null); setDeleteError(null); }}
          onSubmit={doDelete}
        >
          <p className="text-[12.5px]">
            {confirm.transactions > 0
              ? <>This also deletes <strong>{confirm.transactions.toLocaleString()} transactions</strong>,
                  and every balance and holding on the account. Nothing here can bring them back.</>
              : <>It has no transactions, so nothing else goes with it.</>}
            {confirm.origin === "csv" && (
              <> They came from files you imported: getting them back means importing those files again.</>
            )}
            {confirm.origin === "api" && (
              <> If that bank is still connected, the account will reappear, empty, the next time it syncs.</>
            )}
          </p>
        </Dialog>
      )}

      {adding ? (
        <div className="flex flex-wrap items-end gap-2 rounded-xl bg-surface-2 p-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">Name</span>
            <input
              autoFocus value={draft.name} disabled={pending} placeholder="Wallet"
              className={field} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">Kind</span>
            <select value={draft.kind} disabled={pending} className={field}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value })}>
              {KINDS.map((k) => <option key={k} value={k}>{ACCOUNT_KIND_LABEL[k]}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">Currency</span>
            <select
              value={draft.currency} disabled={pending} className={field}
              onChange={(e) => setDraft({ ...draft, currency: e.target.value })}
            >
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} — {c.name}{c.convertible ? "" : " (no rate)"}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" disabled={pending || !draft.name.trim()} onClick={create}>Create</Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div>
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => setAdding(true)}>
            <Plus className="size-3.5" /> Add an account by hand
          </Button>
        </div>
      )}
    </div>
  );
}
