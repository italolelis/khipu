"use client";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { CategoryPicker } from "@/components/category-picker";
import { DateInput } from "@/components/ui/date-input";
import { createTransaction } from "@/app/transactions/actions";
import { createManualAccount } from "@/app/accounts/actions";
import { cn } from "@/lib/utils";
import type { AccountKind } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Record something no importer will ever see.

   THE SIGN IS A CHOICE, NOT A MINUS KEY. Every imported row is signed, and
   asking someone to type "−42.50" for a coffee is how a month's spending ends
   up as a month's income: the field looks right, the total is inverted, and
   the row itself reads perfectly normally in the list. Money out is the
   default because almost everything typed here is.

   AND IT OFFERS TO MAKE A CASH ACCOUNT, because otherwise the only places to
   put a hand-entered row are accounts that sync — where it is one import away
   from existing twice. The alternative had to be one field away, or nobody
   takes it.
--------------------------------------------------------------------------- */

type Account = {
  id: string; name: string; currency: string; kind: AccountKind;
  institution: string; synced: boolean;
};
/** `parentId` so the picker can name a Subcategory after its parent. See `Cat`
 *  in `TransactionTable`, which is the same shape and says why. */
type Cat = { id: string; name: string; bucket: string; parentId?: string | null };

const NEW = "__new__";

/** Only where the kind changes what the account IS. "checking" is the default
 *  and saying so on nine options is noise; empty means say nothing.
 *
 *  `Record<AccountKind, …>` rather than `Record<string, …>`, so a kind added to
 *  the vocabulary cannot reach this dropdown undecided — the compiler asks. A
 *  string key was how `custody` would have arrived here silently unannotated. */
const KIND_NOTE: Record<AccountKind, string> = {
  savings: "savings", brokerage: "brokerage", credit: "card",
  pension: "pension", cash: "cash", custody: "custody",
  checking: "", other: "",
};

export function NewTransactionDialog({
  accounts, categories, onClose, onSaved,
}: {
  accounts: Account[];
  categories: Cat[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);

  /* Default to a manual account, and to CREATING one when there is none.
   *
   * Falling back to `accounts[0]` picked whichever sorted first — a credit
   * card, as it happened — which is both a strange place to record cash and
   * the double-count case. When every account syncs, the honest default is the
   * option that avoids the problem rather than the one that leads with it.
   * Once a cash account exists it wins on the next visit. */
  const [accountId, setAccountId] = useState(accounts.find((a) => !a.synced)?.id ?? NEW);
  const [newAccount, setNewAccount] = useState("");
  const [date, setDate] = useState(today);
  const [out, setOut] = useState(true);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [counterparty, setCounterparty] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const creating = accountId === NEW || accounts.length === 0;
  const chosen = accounts.find((a) => a.id === accountId);

  // Institutions in first-appearance order, which is the order the page sorted
  // them into — alphabetical by account name, so it is at least stable.
  const grouped = accounts.reduce<Array<[string, Account[]]>>((acc, a) => {
    const hit = acc.find(([k]) => k === a.institution);
    if (hit) hit[1].push(a); else acc.push([a.institution, [a]]);
    return acc;
  }, []);

  // Categories that match the direction, for the same reason the row picker
  // filters: a payment cannot be salary.
  const forSign = categories.filter((c) => (out ? c.bucket !== "income" : c.bucket === "income"));

  const submit = () => start(async () => {
    setError(null);

    let target = accountId;
    if (creating) {
      const made = await createManualAccount(newAccount, "cash", chosen?.currency ?? "EUR");
      if (!made.ok) { setError(made.message); return; }
      target = made.id;
    }

    const magnitude = Math.abs(Number(amount));
    const r = await createTransaction({
      accountId: target,
      date,
      amount: out ? -magnitude : magnitude,
      description,
      counterparty,
      categoryId: categoryId || null,
    });
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  });

  const field = "w-full rounded-lg border border-border bg-background px-2 py-1.5 text-[12.5px]";

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
      <div
        role="dialog" aria-modal aria-label="Add a transaction"
        className="flex w-full max-w-md flex-col gap-3 rounded-2xl border border-border bg-popover p-5 shadow-xl"
      >
        <div>
          <h2 className="text-[15px] font-semibold">Add a transaction</h2>
          <p className="text-[12.5px] text-muted-foreground">
            For money no source will import — cash, a foreign account, a loan between friends.
          </p>
        </div>

        {/* Direction first, because it changes what the rest of the form means. */}
        <div className="flex gap-0.5 rounded-lg bg-surface-2 p-0.5">
          {([[true, "Money out"], [false, "Money in"]] as const).map(([v, label]) => (
            <button
              key={label} type="button" onClick={() => { setOut(v); setCategoryId(""); }}
              className={cn(
                "flex-1 rounded-md px-2 py-1 text-[12.5px] transition-colors",
                out === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-muted-foreground">Date</span>
            <DateInput value={date} disabled={pending} className={field}
              onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-muted-foreground">
              Amount{chosen ? ` (${chosen.currency})` : ""}
            </span>
            <input
              type="number" min={0} step="0.01" value={amount} disabled={pending}
              placeholder="0.00" className={`${field} text-right tnum`}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[11.5px] text-muted-foreground">Account</span>
          {/* GROUPED BY INSTITUTION, because the account name is not enough.
              Four of these are bunq sub-accounts — Main, USD, Emergency Funds,
              Food and Drinks — and a flat list said nothing about which bank
              any of them belonged to. Two banks will eventually both have a
              "Main".

              And "(syncs)" is gone from the labels. It was on every single
              option, which makes it decoration: a qualifier that applies to
              everything distinguishes nothing. It now marks the exception —
              the accounts that DON'T sync — which is the useful direction,
              and the double-count warning below says the rest. */}
          <select value={accountId} disabled={pending} className={field}
            onChange={(e) => setAccountId(e.target.value)}>
            {grouped.map(([institution, list]) => (
              <optgroup key={institution} label={institution}>
                {list.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.currency !== "EUR" ? ` · ${a.currency}` : ""}
                    {KIND_NOTE[a.kind] ? ` · ${KIND_NOTE[a.kind]}` : ""}
                    {a.synced ? "" : " · manual"}
                  </option>
                ))}
              </optgroup>
            ))}
            <option value={NEW}>＋ New cash account…</option>
          </select>
        </label>

        {creating && (
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-muted-foreground">New account name</span>
            <input value={newAccount} disabled={pending} placeholder="Wallet" className={field}
              onChange={(e) => setNewAccount(e.target.value)} />
          </label>
        )}

        {/* Said before saving, not after, because this one is avoidable: the
            "New cash account" option is right there in the same control. */}
        {chosen?.synced && (
          <p className="text-[11.5px] text-[var(--chart-4)]">
            {chosen.institution} · {chosen.name} syncs. If this payment later imports from the
            bank you will have it twice — a cash account avoids that.
          </p>
        )}

        <label className="flex flex-col gap-1">
          <span className="text-[11.5px] text-muted-foreground">Description</span>
          <input value={description} disabled={pending} placeholder="Market, cash" className={field}
            onChange={(e) => setDescription(e.target.value)} />
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-muted-foreground">Who (optional)</span>
            <input value={counterparty} disabled={pending} className={field}
              onChange={(e) => setCounterparty(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-muted-foreground">Category</span>
            <CategoryPicker
              value={categoryId} disabled={pending} className={field}
              onChange={setCategoryId} categories={forSign}
              leading={[{ value: "", label: "— uncategorised —" }]}
            />
          </label>
        </div>

        {error && <p className="text-[12px] text-destructive">{error}</p>}

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button
            size="sm" onClick={submit}
            disabled={pending || !description.trim() || !(Number(amount) > 0)
              || (creating && !newAccount.trim())}
          >
            Add
          </Button>
        </div>
      </div>
    </div>
  );
}
