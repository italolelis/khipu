/* ---------------------------------------------------------------------------
   `get_tax_pack` (#46): `GET /tax/years/{year}`, the Form inputs Khipu prepared for
   one Tax year's official forms. With no year it reads `GET /tax/years` first and
   opens the year being prepared, which is the question an assistant is usually
   asked ("help me with my return").

   A YEAR WITH NO PACK IS AN ANSWER, NOT AN ERROR. "No tax forms for Portugal yet" is
   what the page says and what the summary says, word for word, so an assistant never
   fills the gap with another country's forms.

   THE SUMMARY STATES NO MONEY. A Tax pack is many figures on many lines and none of
   them is the tax owed; a one-line total would read as one. It says how many lines
   are entered and how many need the reader, which is the page's own headline.
--------------------------------------------------------------------------- */
import { z } from "zod/v4";
import { Money, MoneyFigure } from "../figures.js";
import { dropNulls } from "../compact.js";
import { defineTool, success } from "../tool.js";

/* A form filed once per subject (Anlage V, per property) appears once per subject. */
const Subject = z.object({ kind: z.string(), id: z.string(), name: z.string() });

const Line = z.object({
  key: z.string(), line_key: z.string(), form: z.string(), line_number: z.number().optional(), official_label: z.string().optional(),
  plain_label: z.string(), explanation: z.string(), authority: z.string(),
  figure: MoneyFigure, derived: MoneyFigure, override: Money.optional(),
  provenance: z.enum(["DERIVED", "OVERRIDE", "WITHHELD"]),
  /* #51: present only on a filed pack's line whose figure is not the one filed. */
  changed_since_filing: z.object({ was: MoneyFigure, added: z.boolean() }).optional(),
  entered: z.boolean(), needs_you: z.boolean(), takes_cents: z.boolean(),
  fix: z.string().optional(),
  /* #43: a certificate line's figure is copied from this document, and Khipu's sum only checks it. */
  figure_from: z.object({ document_key: z.string(), label: z.string() }).optional(),
  cross_check: z.object({ khipu: MoneyFigure, difference: Money.optional(), matches: z.boolean().optional() }).optional(),
  workings: z.array(z.string()),
  sources: z.array(z.object({ label: z.string(), amount: Money })), documents: z.array(z.string()),
});

export const TaxPack = z.object({
  year: z.number(),
  state: z.enum(["OPEN", "PREPARING", "FILED", "NO_RESIDENCE", "CHANGED_RESIDENCE", "NO_FORMS"]),
  provisional: z.boolean(),
  country: z.object({ code: z.string(), name: z.string() }).optional(),
  currency: z.string().optional(),
  residence: z.object({ country: z.string().optional(), source: z.string(), changed_residence: z.boolean() }),
  unavailable: z.object({ why: z.string(), reason: z.string() }).optional(),
  lines_entered: z.number(), lines_total: z.number(), lines_ready: z.number(),
  /* #61: `confirmed` is the owner's occupation for this year; `profile` is only what is offered for them to confirm. */
  occupation: z.object({ confirmed: z.string().optional(), profile: z.string().optional() }).optional(),
  filing: z.object({
    filed_on: z.string(), lines_changed: z.number(),
    /* #61: what the pack was prepared under when it was filed; absent when none was confirmed then. */
    occupation: z.string().optional(),
    removed: z.array(z.object({ key: z.string(), plain_label: z.string(), was: MoneyFigure })),
  }).optional(),
  forms: z.array(z.object({
    key: z.string(), ref: z.string(), subject: Subject.optional(), name: z.string(), plain: z.string(), reading: z.string(),
    lines_entered: z.number(), lines_total: z.number(), lines_needing_you: z.number(), lines: z.array(Line),
  })),
  documents: z.array(z.object({
    key: z.string(), document_key: z.string(), subject: Subject.optional(),
    label: z.string(), why: z.string(), gathered: z.boolean(), note: z.string().optional(),
    lines: z.array(z.string()),
  })),
});

type Pack = z.infer<typeof TaxPack>;
type Years = { open_year: number; leading_year?: number };

export const getTaxPack = defineTool({
  name: "get_tax_pack",
  title: "Get a Tax pack",
  description:
    "The Form inputs Khipu prepared for one Tax year's official tax forms, keyed to each form and line number, for typing into "
    + "filing software or handing to an advisor. Each line's `figure` is KNOWN or WITHHELD with the condition that would fill it; "
    + "`derived` is Khipu's own figure, kept beside the owner's Line override when there is one. A line with `figure_from` is copied by the owner "
    + "from that document (a bank's Tax certificate): its `figure` is the owner's entry only, and `cross_check` says how Khipu's own sum compares. "
    + "Khipu NEVER states the tax owed or a refund, "
    + "and nothing here is one. A year with no pack has `unavailable` with the reason (no forms for that country yet, no residence recorded, "
    + "or a year of moving country); never substitute another country's forms. `year` defaults to the year being prepared. "
    + "Needs the khipu.tax.read Permission.",
  permissions: ["khipu.tax.read"],
  inputSchema: z.object({
    year: z.number().int().optional().describe("The Tax year, such as 2025. Defaults to the year being prepared."),
  }),
  outputSchema: TaxPack,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(args, api) {
    let year = args.year;
    if (year === undefined) {
      const y = await api.request<Years>((c) => c.GET("/tax/years"));
      if (!y.ok) return y.result;
      year = y.data.leading_year ?? y.data.open_year;
    }
    const r = await api.request<Pack>((c) => c.GET("/tax/years/{year}", { params: { path: { year: year! } } }));
    if (!r.ok) return r.result;
    const p = dropNulls(r.data);
    if (p.unavailable) return success(p, `${p.year}: ${p.unavailable.reason}.`);
    const needs = p.forms.reduce((n, f) => n + f.lines_needing_you, 0);
    const parts = [
      `${p.year}${p.provisional ? " (open, provisional)" : ""}, ${p.country?.name ?? ""}`.trim(),
      `${p.lines_entered} of ${p.lines_total} lines entered`,
      `${p.lines_ready} with a figure`,
    ];
    if (needs) parts.push(`${needs} need${needs === 1 ? "s" : ""} the owner`);
    if (p.filing) {
      parts.push(`filed ${p.filing.filed_on}`);
      if (p.filing.lines_changed) parts.push(`${p.filing.lines_changed} changed since filed`);
    }
    return success(p, `${parts.join("; ")}.`);
  },
});
