# 36. A Tax pack prepares Form inputs, never a liability

Date: 2026-12-06

Status: Superseded by [ADR-0044](0044-core-is-the-money-record-and-tax-goals-and-insurance-leave-it.md): Tax leaves core. Previously: Accepted. Settled
in a grilling session before any code, over what Khipu
should do for a reader at tax time.

## Context

Khipu already holds most of what an annual return asks about a person's wealth:
every trade, dividend, interest payment, loan event and property cost, with
prices and exchange rates for every date. A reader still waits each spring for
their banks' annual tax certificates and types figures from them into filing
software, or collects paper for an advisor, because Khipu says nothing about tax
years.

It said nothing on purpose. The jurisdiction packs compute "no liability", and
the glossary forbids presenting realised gains by tax year "as though that made
it a tax figure". Both rules exist because a tax figure is where a confident
wrong number does the most harm: the reader files it.

Research found no import path into consumer filing tools. Taxfix has no API and
no file import; WISO imports crypto CSVs and nothing else; Mein ELSTER takes no
form data; submitting to ELSTER directly needs a registered vendor ID per
operator, which a self-hosted app cannot have. Every tool and every advisor ends
at the same place: the official form and its numbered lines.

## Decision

**Khipu prepares a Tax pack: Form inputs keyed to the official Form lines of one
Tax year, each with its workings and the documents behind it. It never states
the tax due, never estimates a refund and never files.**

A Form input is allowed when it is arithmetic over facts Khipu holds plus a rule
the jurisdiction pack cites by legal section: interest paid on a Loan in the year,
depreciation as basis × rate × months / 12, a disposal gain under the
jurisdiction's disposal order and currency conversion, a deemed fund distribution
from a published base rate. Three things stay out:

- **The liability.** It needs the payslip, a spouse's income and every deduction
  Khipu has never seen. An estimate would be the confident wrong number this
  project exists to refuse.
- **Allowances netted against a total.** The form and the tax office apply them;
  Khipu reports the inputs they apply to.
- **Choices the law leaves to the reader**: a depreciation method, spreading a
  repair over several years, an election to be taxed at the personal rate. Each
  option's figure is shown beside the other, and Khipu picks none.

**Khipu works from the data it already holds, and asks last.** Every fact a Form
input needs is sought in this order: a fact a Source recorded; a default the
pack derives from facts (a joint account held by spouses splits half each); a
model's proposal from documents, confirmed by the reader in bulk; and only then
a question. The reader is asked for as little as the data allows, because the
job is to help them fill in the software or brief the advisor they already use,
not to become another form to fill in.

**Tax certificates are not imported or read.** A bank's annual certificate
changes layout from year to year and differs per issuer, so reading one means
OCR and a parser per issuer per year: more machinery than the figure is worth
when the ledger already holds the trades it summarises. Khipu derives the same
lines from its own data. A reader who prefers another figure for a line enters
a Line override, which outranks the Form input, with the derived figure kept
beside it.

*Amended (December 2026): certificate lines.* A line the issuer's certificate
states by definition declares the document (`FormLine.figureFrom`), and its
figure is the one the reader copies from it, never Khipu's. Khipu's derivation
stays as a cross-check beside it: a difference is shown and not resolved, and a
derivation Khipu cannot complete says so without blocking the line. Germany
declares Anlage KAP Zeilen 7, 8 and 37 to 39 this way, because on real data the
ledger's Zeile 7 waited on every earlier year's loss pot and every unclassified
fund, while the reader held the figure all along. The certificate is still not
imported or read: the reader types one number.

**Missing inputs are withheld, never inferred.** A line that needs a fact no
Source recorded, such as the tax deducted from a dividend or a fund's tax
classification, is withheld with its reason. It is never back-filled from a
treaty rate or read off an instrument's name.

**Every jurisdiction is silent until its pack declares forms.** The Tax pack is a
port on the jurisdiction pack, in the way `fields` and `marginal()` are. A
country with no forms declared shows that it has none; it never borrows
another's. Germany is the first pack to declare them.

## Considered options

- **Mirror one filing tool's question order** (Taxfix's). Undocumented, changes
  without notice, and useless to the reader of any other tool or an advisor.
- **Only tag transactions as tax-relevant** and leave the assembly to the reader.
  Safe, and leaves the hard part (depreciation, deemed distributions, disposal
  gains in the home currency) exactly where people get it wrong by hand.
- **Show an estimated refund or liability.** Rejected for the reason above.
- **Submit to the tax authority.** Not available to a self-hosted app (vendor
  registration per operator), and it would make Khipu answerable for the return.
- **Import each bank's Tax certificate and compare it line by line.** A useful
  check on the ledger, but it needs a PDF parser per issuer that breaks with
  every template change, and an upload the reader should not have to make.

## Consequences

- The glossary's rule against grouping realised gains by tax year now has one
  exception, the Tax pack, and the **Realised gain** entry says so.
- Form line numbers move between years, so line maps are versioned per Tax year
  in the pack. A year whose layout is unknown shows its figures without line
  numbers rather than under the previous year's.
- Several Form inputs need facts no adapter stores yet (the tax deducted from a
  dividend, gross and net). Capturing them is adapter and schema work, and the
  lines that need them are withheld until it is done.
