"use client";

import { useState } from "react";
import { Building2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Empty, Section } from "@/components/ui/section";
import { DataTable } from "@/components/ui/data-table";
import { Dt } from "@/components/ui/date-text";
import { Money } from "@/components/ui/money";
import { EmployerDialog, type EmployerDraft } from "@/components/equity/EmployerDialog";
import { PriceDialog } from "@/components/equity/PriceDialog";
import { RowActions } from "@/components/equity/RowActions";
import { removeEmployer } from "@/app/equity/actions";
import { useRefresh } from "@/lib/use-refresh";
import { EQUITY_VIEWS } from "@/lib/navigation";
import type { EmployerRow } from "@/lib/equity-records";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   Equity's Employers tab: who granted it, and the share price on file for each.

   ITS OWN ROUTE AND ITS OWN FIGURE (ADR-0030). It was the second half of one
   view that drew the Grants hero over a company table; as a tab it leads with
   what it is about, a count of companies, and reads the employer list and
   nothing else. No grant arithmetic runs to draw it.

   THE FIGURE IS A COUNT AND SAYS WHAT IT IS NOT. Nothing here is a euro amount,
   and a share price on file is the one input every Scenario figure on the Grants
   tab rests on, so the hero's note names how many companies have one.
--------------------------------------------------------------------------- */

export function EquityEmployers({ employers, currencies }: {
  employers: EmployerRow[];
  /** What the price dialog's currency picker offers. From `getCurrencyOptions`. */
  currencies: CurrencyOption[];
}) {
  const [pricing, setPricing] = useState<EmployerRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<EmployerDraft | null>(null);
  const [removing, setRemoving] = useState<EmployerRow | null>(null);
  const [pending, setPending] = useState(false);
  const [flash, setFlash] = useState<{ ok: boolean; message: string } | null>(null);
  const refresh = useRefresh();

  const announce = (message: string) => { setFlash({ ok: true, message }); refresh(); };
  const priced = employers.filter((e) => e.assumption).length;

  return (
    <>
      <Page
        hero={
          <Hero
            label="Employers"
            /* A COUNT OF NOTHING IS 0, NOT A DASH: the app knows it has recorded
               no company, which is a different fact from not knowing. */
            value={String(employers.length)}
            note={employers.length === 0
              ? "none recorded yet · nothing here is part of net worth"
              : `${priced} with a share price on file · nothing here is part of net worth`}
          >
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" />
              Add employer
            </Button>
          </Hero>
        }
        notices={flash ? <Callout variant={flash.ok ? "info" : "warn"}>{flash.message}</Callout> : undefined}
      >
        <p data-slot="view-blurb" className="text-[12.5px] leading-relaxed text-muted-foreground">
          {EQUITY_VIEWS.find((i) => i.key === "employers")!.blurb}
        </p>
        <Section
          title="Employers"
          icon={Building2}
          description="Who granted it. Several grants sit under one employer, and each one is recorded once."
        >
          {employers.length === 0 ? (
            <Empty>
              Nothing here yet. An employer is a name; the grants it gave you are recorded
              under it.
            </Empty>
          ) : (
            <DataTable
              rows={employers}
              rowKey={(e) => String(e.id)}
              pageSize={25}
              columns={[
                {
                  key: "name",
                  header: "Employer",
                  sort: (e: EmployerRow) => e.name,
                  render: (e: EmployerRow) => (
                    <span className="flex flex-col">
                      <span className="font-medium">{e.name}</span>
                      {e.note && (
                        <span className="text-[11.5px] text-muted-foreground">{e.note}</span>
                      )}
                    </span>
                  ),
                },
                {
                  key: "where",
                  header: "Where",
                  secondary: true,
                  render: (e: EmployerRow) => (
                    <span className="text-muted-foreground">{e.where || "—"}</span>
                  ),
                },
                {
                  key: "grants",
                  header: "Grants",
                  align: "right",
                  sort: (e: EmployerRow) => e.grants,
                  render: (e: EmployerRow) => <span className="tnum">{e.grants}</span>,
                },
                {
                  key: "price",
                  header: "Share price",
                  align: "right",
                  secondary: true,
                  sort: (e: EmployerRow) => e.assumption?.sharePrice ?? -1,
                  /* ON THE EMPLOYER, WHERE IT BELONGS. A share price is a fact
                     about a company, and the date is beside it because an
                     eighteen-month-old guess should look eighteen months old. */
                  render: (e: EmployerRow) => (
                    <button
                      type="button"
                      onClick={() => setPricing(e)}
                      className="text-right hover:underline"
                    >
                      {e.assumption ? (
                        <span className="flex flex-col items-end">
                          <span className="tnum">
                            <Money n={e.assumption.sharePrice} currency={e.assumption.currency} decimals />
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            <Dt iso={e.assumption.on} />
                          </span>
                        </span>
                      ) : (
                        <span className="text-[12px] text-muted-foreground">put one on file</span>
                      )}
                    </button>
                  ),
                },
                {
                  key: "act",
                  header: "",
                  align: "right",
                  render: (e: EmployerRow) => (
                    <RowActions
                      describe={e.name}
                      disabled={pending}
                      onEdit={() => setEditing(e)}
                      onRemove={() => setRemoving(e)}
                    />
                  ),
                },
              ]}
            />
          )}
        </Section>
      </Page>

      {pricing && (
        <PriceDialog
          /* READ BACK OUT OF THE LIST, not held in state: saving refreshes the
             page, and a dialog holding the employer it opened with would redraw
             the old price. */
          employer={employers.find((e) => e.id === pricing.id) ?? pricing}
          currencies={currencies}
          onClose={() => setPricing(null)}
          onSaved={announce}
        />
      )}

      {(adding || editing) && (
        <EmployerDialog
          existing={editing}
          onClose={() => { setAdding(false); setEditing(null); }}
          onSaved={announce}
        />
      )}

      {removing && (
        <Dialog
          label={`Remove ${removing.name}`}
          title={`Remove ${removing.name}?`}
          description={removing.grants === 0
            ? "No grants are recorded under it, so nothing else goes."
            : `This also removes ${removing.grants} ${removing.grants === 1 ? "grant" : "grants"} recorded under it.`}
          busy={pending}
          submitLabel="Remove employer"
          onCancel={() => setRemoving(null)}
          onSubmit={async () => {
            setPending(true);
            const r = await removeEmployer(removing.id);
            setPending(false);
            setFlash(r);
            if (r.ok) refresh();
            setRemoving(null);
          }}
        >
          <p className="text-[13px] text-muted-foreground">
            Net worth is unchanged either way — nothing in this section is part of it.
          </p>
        </Dialog>
      )}
    </>
  );
}
