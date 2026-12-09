import assert from "node:assert/strict";
import { test } from "node:test";
import { detectCosts, matchCostPattern, type CostRow } from "../detect";

/* ---------------------------------------------------------------------------
   Recognising a property cost, with no database and no clock.

   A COUNTRY WITH NO PACK PROPOSES NOTHING. That is the rule this file exists to
   hold, and it is not a limitation — it is the feature. The patterns are
   statutory names in the local language, so a pack is the only thing that could
   supply them; guessing "transfer tax" into a German bank export would match
   nothing, and guessing it into an English one would match a currency-transfer
   fee. Silence is the correct output for an unresearched country, exactly as it
   is for its figures.

   AND IT HAS TO NAME WHAT MATCHED. A proposal the reader cannot check is one
   they have to either trust or ignore, and both are worse than one they can
   verify in a second.
--------------------------------------------------------------------------- */

let nextId = 1;
const row = (over: Partial<CostRow> = {}): CostRow => {
  const id = nextId++;
  return {
    key: `tx:${id}`, transactionId: id, splitId: null, date: "2026-03-04",
    amount: -12_600, currency: "EUR", description: "Payment", counterparty: null, ...over,
  };
};

test("a German transfer duty is recognised by its statutory name", () => {
  const [p] = detectCosts([row({ counterparty: "FINANZAMT GRUNDERWERBSTEUER" })], "DE");
  assert.ok(p, "matched");
  assert.equal(p!.best.kind, "transfer-tax");
  assert.equal(p!.best.localName, "Grunderwerbsteuer", "the pack's word, not the neutral one");
  assert.equal(p!.best.label, "Transfer tax", "and the core's word, so it groups across countries");
  assert.equal(p!.best.matched, "grunderwerbsteuer", "and the evidence the reader can check");
  assert.equal(p!.best.matchedIn, "counterparty");
  assert.deepEqual(p!.alternatives, [], "one word, one kind, nothing to choose between");
  assert.equal(p!.amount, 12_600, "positive: the sign is implied by a cost being money out");
});

test("a country with no pack proposes nothing, whatever the words say", () => {
  /* GB, US and PT deliberately have no property pack. A charge that reads
     exactly like a property cost in English still proposes nothing, because
     nothing has been researched about what buying there involves. */
  const rows = [
    row({ counterparty: "HMRC Stamp Duty Land Tax" }),
    row({ description: "Conveyancing solicitor — completion" }),
    row({ counterparty: "Land Registry fee" }),
  ];
  for (const code of ["GB", "US", "PT", "JP", "XX", null, "", "not-a-country"]) {
    assert.deepEqual(
      detectCosts(rows, code), [],
      `${code ?? "null"} was given detection it has no pack for`,
    );
  }
});

test("the payee is stronger evidence than the memo, and wins when both match", () => {
  /* A counterparty is what the bank says the money went to. A description is
     free text that may be quoting an invoice, a reference, or the payer's own
     note. When they disagree the better one should be the one shown. */
  const [p] = detectCosts([row({
    counterparty: "NOTAR DR SCHMIDT", description: "Grundbuch Eintragung Gebühr",
  })], "DE");
  assert.equal(p!.best.matchedIn, "counterparty");
  assert.equal(p!.best.kind, "notary", "the payee decided it");
  assert.equal(p!.best.matched, "notar");
  assert.deepEqual(
    p!.alternatives.map((a) => a.kind), ["registry"],
    "and the memo's kind is offered rather than thrown away",
  );
});

test("the German completion invoice is one proposal that admits it is unsure", () => {
  /* THE CASE THE PACK ITSELF WARNS ABOUT. "Notar ... Grundschuld" names the
     purchase and the lender's charge, and they have DIFFERENT PURPOSES — notary
     is acquisition and counts toward what the property cost; loan-security is
     financing and does not. The pack lists notary first, so first-match-wins
     would file the financing fee as acquisition and inflate `atCost`.

     Two proposals would be worse still: one payment accepted twice double-counts
     the money. So it is one proposal that carries both kinds and makes the reader
     choose. */
  const found = detectCosts([row({
    description: "Notar Kaufvertrag und Grundschuld Bestellung",
  })], "DE");
  assert.equal(found.length, 1, `one proposal, got ${found.length}`);
  assert.equal(found[0]!.best.kind, "notary");
  assert.ok(
    found[0]!.alternatives.some((a) => a.kind === "loan-security"),
    "the financing reading is offered, not silently discarded",
  );
  const purposes = [found[0]!.best, ...found[0]!.alternatives].map((m) => m.kind);
  assert.ok(purposes.includes("notary") && purposes.includes("loan-security"),
    "both readings survive to the screen");
});

test("the same kind matched twice is not an ambiguity", () => {
  /* A payee and a memo both saying "notar" is one kind found in two places.
     Offering the reader that choice twice would manufacture doubt the evidence
     does not support. */
  const [p] = detectCosts([row({
    counterparty: "NOTAR DR SCHMIDT", description: "Notar Rechnung 4471",
  })], "DE");
  assert.deepEqual(p!.alternatives, []);
  assert.equal(p!.best.matchedIn, "counterparty", "and the stronger field is the one cited");
});

test("money coming IN is never a cost", () => {
  /* A refunded notary fee matches every pattern the payment did. Proposing it
     would put a negative into what the property cost. */
  assert.deepEqual(
    detectCosts([row({ amount: 900, counterparty: "NOTAR DR SCHMIDT" })], "DE"), [],
  );
});

test("Brazil is matched by its own words, and does not borrow Germany's", () => {
  const [itbi] = detectCosts([row({ description: "ITBI PREFEITURA" })], "BR");
  assert.equal(itbi!.best.kind, "transfer-tax");
  assert.equal(itbi!.best.localName, "ITBI");

  assert.deepEqual(
    detectCosts([row({ counterparty: "FINANZAMT GRUNDERWERBSTEUER" })], "BR"), [],
    "a German word proposes nothing against a Brazilian pack",
  );
  assert.deepEqual(
    detectCosts([row({ description: "ITBI PREFEITURA" })], "DE"), [],
    "and the reverse",
  );
});

test("an accented pattern and its unaccented spelling both match", () => {
  /* Bank exports strip diacritics unpredictably — the same Brazilian registry
     appears as "cartório" and "cartorio" depending on the exporter. The pack
     lists both, and this pins that it must keep doing so. */
  for (const text of ["CARTORIO DE REGISTRO", "CARTÓRIO DE REGISTRO"]) {
    const [p] = detectCosts([row({ description: text })], "BR");
    assert.ok(p, `${text} was not recognised`);
    assert.equal(p!.best.kind, "registry");
  }
});

test("matching is case-insensitive, because bank exports are shouted", () => {
  for (const text of ["notar", "NOTAR", "Notar Dr. Schmidt"]) {
    assert.ok(detectCosts([row({ counterparty: text })], "DE")[0], `${text} was not recognised`);
  }
});

test("an ordinary shop is not a property cost", () => {
  assert.deepEqual(detectCosts([
    row({ counterparty: "REWE MARKT GMBH" }),
    row({ counterparty: "AMAZON EU SARL", description: "Order 402-1198" }),
  ], "DE"), []);
});

test("proposals come back newest first", () => {
  nextId = 100;
  const found = detectCosts([
    row({ date: "2024-01-02", counterparty: "NOTAR A" }),
    row({ date: "2026-05-06", counterparty: "NOTAR B" }),
    row({ date: "2025-03-04", counterparty: "NOTAR C" }),
  ], "DE");
  assert.deepEqual(found.map((p) => p.date), ["2026-05-06", "2025-03-04", "2024-01-02"]);
});

test("matchCostPattern carries the evidence out with the verdict", () => {
  assert.deepEqual(matchCostPattern("DE", "MAKLER PROVISION", "counterparty"), [{
    kind: "agent", label: "Estate agent", localName: "Maklerprovision",
    matched: "makler", matchedIn: "counterparty",
  }]);
  assert.deepEqual(matchCostPattern("GB", "Stamp Duty"), [], "no pack, no verdict");
  assert.deepEqual(matchCostPattern("DE", "REWE"), [], "no match, no guess");
});

/* --------------------------- loan interest -------------------------------
   A LENDER'S INTEREST DEBIT IS A LOAN'S, AND IT SAYS WHICH. German banks book a
   loan instalment as "Darl.-Leistung <account> Zinsen <amount>" when the debit is
   interest alone; the loan's stored reference is written another way (spaces,
   dashes), so it is compared on its digits. "Zinsen" alone is far too common to
   match on (an overdraft charges "Sollzinsen"), so it counts only beside one of
   THIS property's loans, and a debit naming another property's loan is never
   proposed here. A debit that also repays principal is not interest alone, and a
   payout of the loan is not a cost at all. Invented numbers. */

const LOANS = {
  own: [{ name: "Main loan", lender: "Testbank", reference: "4711-0815-22" }],
  others: [{ name: "Other flat's loan", lender: "Otherbank", reference: "9988 7766 55" }],
};

test("an interest debit naming this property's loan by its digits is loan interest", () => {
  const [p] = detectCosts([row({ amount: -450, description: "Rechnung Darl.-Leistung 4711081522 Zinsen 450,00" })], "DE", LOANS);
  assert.equal(p?.best.kind, "loan-interest");
  assert.equal(p?.best.localName, "Schuldzinsen");
  assert.equal(p?.amount, 450);
});

test("interest that names no loan, a repayment, a payout, or another property's loan is not proposed", () => {
  const rows = [
    row({ amount: -12, description: "Abschluss Sollzinsen" }),
    row({ amount: -950, description: "Darl.-Leistung 4711081522 Zinsen 450,00 Tilgung 500,00" }),
    row({ amount: -100_000, description: "Auszahlung Darlehen 4711081522 Zinsen" }),
    row({ amount: -300, description: "Rechnung Darl.-Leistung 9988776655 Zinsen 300,00" }),
  ];
  assert.deepEqual(detectCosts(rows, "DE", LOANS).filter((p) => p.best.kind === "loan-interest"), []);
});

test("a reference that stores several numbers matches on any one of them", () => {
  /* Found on real data: the reference field held "Konto <account> / IBAN <iban>",
     and its digits run together named nothing a bank export ever prints. */
  const loans = {
    own: [{ name: "Main loan", lender: null, reference: "Konto 4711081522 / DE12 3456 7890 1234 5678 90" }],
    others: [{ name: "Other flat's loan", lender: null, reference: "Konto 9988776655 / DE98 7654 3210 9876 5432 10" }],
  };
  const [p] = detectCosts([row({ amount: -450, description: "Rechnung Darl.-Leistung 4711081522 Zinsen 450,00" })], "DE", loans);
  assert.equal(p?.best.kind, "loan-interest");
  assert.deepEqual(detectCosts([row({ amount: -300, description: "Rechnung Darl.-Leistung 9988776655 Zinsen 300,00" })], "DE", loans), []);
});

test("the statute's own word for commitment interest needs no loan named, but never another's", () => {
  const [p] = detectCosts([row({ amount: -80, description: "Bereitstellungszinsen Q1" })], "DE", LOANS);
  assert.equal(p?.best.kind, "loan-interest");
  assert.deepEqual(detectCosts([row({ amount: -80, description: "Bereitstellungszinsen 9988776655" })], "DE", LOANS), []);
});
