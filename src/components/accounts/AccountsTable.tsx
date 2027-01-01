"use client";
import { Fragment, useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  createManualAccount, deleteAccount, previewDeleteAccount, updateAccount,
} from "@/app/accounts/actions";
import { cn } from "@/lib/utils";
import { plural } from "@/lib/format";
import { TONE_TEXT } from "@/components/ui/tone";
import { Dt } from "@/components/ui/date-text";
import type { AccountOverview } from "@/lib/accounts";
import type { CurrencyOption } from "@/lib/money/currency";
import type { Freshness } from "@/lib/source-freshness";
import { ACCOUNT_KINDS, ACCOUNT_KIND_LABEL } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   The accounts, and where each one came from (the Sources page's table, #103).

   THE BALANCE COLUMN IS GONE, and with it the converted line, the positions line and
   the "summed from" note that hung off it. Sources answers "is my data current?";
   the one place a balance is drawn is Net worth, and a second table of them is a
   second definition of that figure which can disagree with the first (ADR-0038).
   What took its place is the account's Route and its newest day, the two columns
   that appear nowhere else.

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

/* A ROUTE, IN THE WORDS A READER USES (GLOSSARY.md § How data gets in): a Source's
   own API or an Aggregator is a sync, a Statement the reader uploads is a file, and an
   account added by hand has no Route at all, which is why it is never stale. The hint
   is what decides what is safe to do to the row, so it is on the row. */
const ROUTE: Record<string, { label: string; hint: string }> = {
  api: { label: "sync", hint: "Updates when you press Sync. A rename may be overwritten." },
  csv: { label: "file", hint: "Only changes when you upload a file." },
  manual: { label: "by hand", hint: "Yours alone: nothing syncs or corrects it." },
};

/* WHICH account, not only its name. Two rows can share one ("Girokonto" from a
   statement and from a bank connection), and a confirmation that names only the
   account let the wrong one be deleted (found in testing). */
type Pending = {
  id: string; name: string; transactions: number; origin: string;
  institution: string; externalId: string | null;
} | null;

export function AccountsTable({
  accounts, currencies, freshness,
}: {
  accounts: AccountOverview[];
  /**
   * Built server-side from `Intl.supportedValuesOf("currency")` and the stored
   * rates — never a list in this file. A component that owns its own currency
   * array is a component that is wrong the day someone opens an account
   * somewhere nobody thought of.
   */
  currencies: CurrencyOption[];
  /** How fresh each Source is, from the one function the hero and the rail read. */
  freshness: Freshness;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Pending>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", kind: "cash", currency: "EUR" });

  const ages = new Map(freshness.sources.map((x) => [x.label, x]));
  const undated = new Set(freshness.undated);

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
    "text-base hover:border-border focus:border-border focus:bg-background " +
    "focus:outline-none disabled:opacity-60";
  const field = "rounded-lg border border-border bg-background px-2 py-1 text-base";

  /* THE SAME TWO CONTROLS IN TWO PLACES: a column each on a wide screen, and one line under
     the name on a phone, where seven columns ran off the edge and hid the newest day. */
  const kindOf = (a: AccountOverview) => (
    <select
      defaultValue={a.kind} disabled={pending} aria-label={`Kind of ${a.name}`}
      /* A MINIMUM WIDTH, because a select shrinks to fit the column before the name input
         does, and at a narrow width "Credit card" was clipped to "C". */
      className={cn(quiet, "min-w-[6.5rem] cursor-pointer appearance-none text-muted-foreground")}
      onChange={(e) => save(a.id, { kind: e.target.value })}
    >
      {KINDS.map((k) => <option key={k} value={k}>{ACCOUNT_KIND_LABEL[k]}</option>)}
    </select>
  );
  const currencyOf = (a: AccountOverview) => (
    <select
      defaultValue={a.currency} disabled={pending} aria-label={`Currency of ${a.name}`}
      className={cn(quiet, "min-w-[4rem] cursor-pointer appearance-none text-muted-foreground")}
      onChange={(e) => save(a.id, { currency: e.target.value })}
    >
      {currencies.map((c) => (
        <option key={c.code} value={c.code}>{c.code}{c.convertible ? "" : " (no rate)"}</option>
      ))}
    </select>
  );

  return (
    <div className="flex flex-col gap-3">
      {msg && (
        <p className={cn("text-sm", msg.ok ? "text-[var(--pos)]" : "text-destructive")}>
          {msg.text}
        </p>
      )}

      {/* NO COLUMNS FOR NOTHING. Six headings over an empty body is a table
          claiming to show something, and it is what the reader met on a first
          run — the route says what an account is instead, and this still renders
          so the way to make one by hand does not disappear with the rows. */}
      {accounts.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-base">
            <thead>
              <tr className="text-left text-sm font-medium text-muted-foreground">
                <th className="pb-1 font-medium">Account</th>
                {/* Padded like the cells under them, so the headings stop
                    running into each other as "KIND CURRENCY TRANSACTIONS". */}
                <th className="pb-1 pr-2 font-medium max-sm:hidden">Kind</th>
                <th className="pb-1 pr-2 font-medium max-sm:hidden">Currency</th>
                <th className="pb-1 pr-2 font-medium max-sm:hidden">Route</th>
                <th className="pb-1 pr-3 text-right font-medium max-sm:hidden">Transactions</th>
                <th className="pb-1 pr-3 text-right font-medium">Latest day</th>
                <th className="pb-1" />
              </tr>
            </thead>
            <tbody>
              {grouped.map(([institution, list]) => (
                <Fragment key={institution}>
                  <tr>
                    <td colSpan={7} className="pt-6 pb-1.5">
                      <div className="flex flex-wrap items-baseline gap-x-2 border-b border-border pb-1.5">
                        <span className="text-base font-medium">{institution}</span>
                        {/* THE SOURCE'S OWN FRESHNESS, stated once, where the Source is
                            named: its newest day across all its accounts, and a
                            warning when that is older than the threshold. It is the
                            same `sourceFreshness` the hero and the rail read. A
                            Source added by hand is not one, so it says neither. */}
                        {ages.get(institution) && (
                          <span className="text-sm text-muted-foreground">
                            newest day <Dt iso={ages.get(institution)!.latest} />
                          </span>
                        )}
                        {ages.get(institution)?.stale && (
                          <span className={cn("text-sm font-medium", TONE_TEXT.warn)}>
                            stale, {plural(ages.get(institution)!.ageDays, "day")} old
                          </span>
                        )}
                        {undated.has(institution) && (
                          <span className="text-sm text-muted-foreground">nothing imported yet</span>
                        )}
                      </div>
                    </td>
                  </tr>
                  {list.map((a) => (
                    <tr key={a.id} className="group border-b border-border align-middle">
                      {/* Pulled out by the control's own padding, so a name starts under its heading. */}
                      <td className="py-0.5 pr-2 [&>*]:-ml-1.5">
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
                          <div className="truncate px-1.5 pb-0.5 font-mono text-sm text-muted-foreground max-sm:max-w-[12rem]">
                            {a.externalId}
                          </div>
                        )}
                        <div className="flex sm:hidden">{kindOf(a)}{currencyOf(a)}</div>
                      </td>
                      <td className="py-0.5 pr-2 max-sm:hidden">
                        {kindOf(a)}
                      </td>
                      <td className="py-0.5 pr-2 max-sm:hidden">
                        {currencyOf(a)}
                      </td>
                      <td className="py-0.5 pr-2 whitespace-nowrap text-muted-foreground max-sm:hidden">
                        <span title={ROUTE[a.origin]?.hint}>{ROUTE[a.origin]?.label}</span>
                      </td>
                      <td className="py-0.5 pr-3 text-right tnum text-muted-foreground max-sm:hidden">
                        {a.transactions ? a.transactions.toLocaleString() : "–"}
                      </td>
                      {/* THE ACCOUNT'S OWN NEWEST DAY, so a quiet account can be told from a
                          stale Source: a file-imported account looks exactly as current
                          as a synced one until a reader reads this column. */}
                      <td className="py-0.5 pr-3 text-right tnum whitespace-nowrap text-muted-foreground">
                        <Dt iso={a.lastActivity} />
                      </td>
                      <td className="py-0.5 text-right">
                        {/* Destructive, so it stays out of the way until the row
                            is under the cursor — and remains reachable by keyboard. */}
                        <Button
                          variant="ghost" size="icon" disabled={pending}
                          aria-label={`Delete ${a.name}`} onClick={() => askDelete(a)}
                          className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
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
          <p className="text-base">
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
            <span className="text-sm text-muted-foreground">Name</span>
            <input
              autoFocus value={draft.name} disabled={pending} placeholder="Wallet"
              className={field} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm text-muted-foreground">Kind</span>
            <select value={draft.kind} disabled={pending} className={field}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value })}>
              {KINDS.map((k) => <option key={k} value={k}>{ACCOUNT_KIND_LABEL[k]}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm text-muted-foreground">Currency</span>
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
