import assert from "node:assert/strict";
import { test } from "node:test";

/* A FIXED CLOCK. These assertions used the real date, so "daysAway > 0" for a
   2036 milestone was true only until 2036 — a test with an expiry date, which is
   the same defect as a figure with one. `holdingMilestone` takes the date now. */
const ASOF = "2026-08-03";
import {
  costKindOptions, holdingMilestone, holdingReading, propertyRegions, suggestedCosts,
} from "@/lib/property";
import { matchCostPattern } from "@/lib/property/detect";
import { COST_KINDS, costKind, purposeOf } from "@/lib/property/kinds";
import { JURISDICTIONS } from "@/lib/tax/registry";

/* ---------------------------------------------------------------------------
   The local scaffolding, and what happens without it.

   The rule these tests exist to hold: AN UNKNOWN COUNTRY PRODUCES SILENCE, not
   a default. The tax packs already carry that rule in prose — "do NOT reason
   about tax… rather than assuming one" — and the property half is where it is
   easiest to break, because a transfer-duty rate looks harmless to default and
   is wrong everywhere except where it came from.
--------------------------------------------------------------------------- */

test("a country nobody has researched gets no suggestions rather than someone else's", () => {
  for (const code of [null, "XX", "JP", "not-a-country", ""]) {
    assert.deepEqual(suggestedCosts(code, null, 400_000), [],
      `${code} was given costs from another country's pack`);
    assert.deepEqual(propertyRegions(code), []);
    /* THE RESIDENCE DECLARES THE PERIOD NOW, so "a country nobody researched" is
       asked of the residence: neither an unset one nor an unresearched one is
       handed a period, whatever country the property is in. */
    assert.equal(holdingMilestone({ countryCode: "DE", contractDate: "2020-01-01" }, ASOF, code), undefined,
      `a residence of ${code} was given a holding period it may not have`);
  }
});

test("a regional rate is applied once the region is known, and not before", () => {
  const without = suggestedCosts("DE", null, 400_000).find((c) => c.kind === "transfer-tax")!;
  assert.equal(without.ratePct, undefined, "no region means no rate — not a national average");
  assert.equal(without.amount, undefined);

  const hessen = suggestedCosts("DE", "HE", 400_000).find((c) => c.kind === "transfer-tax")!;
  assert.equal(hessen.ratePct, 6);
  assert.equal(hessen.amount, 24_000);

  // The spread between regions is large enough that defaulting would be wrong
  // by five figures on a normal purchase.
  const bayern = suggestedCosts("DE", "BY", 400_000).find((c) => c.kind === "transfer-tax")!;
  assert.equal(bayern.ratePct, 3.5);
  assert.equal(bayern.amount, 14_000);
});

test("the region can be given by name as well as code, because a form may hold either", () => {
  const byName = suggestedCosts("DE", "Hessen", 400_000).find((c) => c.kind === "transfer-tax")!;
  assert.equal(byName.ratePct, 6);
});

test("a cost that genuinely varies offers a range, never a rate", () => {
  // By kind, not by label text — labels moved to the core and a substring match
  // on them tests the wording rather than the behaviour.
  const notary = suggestedCosts("DE", "HE", 400_000).find((c) => c.kind === "notary")!;
  assert.equal(notary.ratePct, undefined, "statutory fees are degressive — a flat % would mislead");
  assert.ok(notary.typicalPctRange, "but the reader still deserves a ballpark");
  assert.equal(notary.amount, undefined, "and no figure is asserted from a range");
});

test("financing costs are declared as such, because the invoice cannot tell you", () => {
  /* The distinction that decides capitalise-vs-expense. In Germany the purchase
     deed and the lender's charge are billed by the same notary, so the payee is
     no guide and the pack has to say. */
  const de = suggestedCosts("DE", "HE", 400_000);
  const financing = de.filter((c) => c.purpose === "financing");
  assert.ok(financing.length >= 1, "the mortgage charge must be separated from the purchase");
  assert.ok(financing.every((c) => /mortgage|charge|Grundschuld/i.test(c.label + c.localName)),
    "only the lender's security should be classed as financing");
  assert.ok(de.some((c) => c.kind === "transfer-tax" && c.purpose === "acquisition"));
});

test("a country with municipal rates offers ranges and no region list", () => {
  const br = suggestedCosts("BR", null, 500_000);
  assert.ok(br.length > 0, "Brazil has a pack");
  assert.deepEqual(propertyRegions("BR"), [], "rates are municipal, so no region table");
  const itbi = br.find((c) => c.kind === "transfer-tax")!;
  assert.equal(itbi.ratePct, undefined);
  assert.ok(itbi.typicalPctRange);
});

test("the holding-period clock runs from the contract, not from handover", () => {
  /* The most common way this is got wrong, and on an off-plan purchase the two
     dates can be years apart. */
  const m = holdingMilestone({
    countryCode: "DE", contractDate: "2026-05-28",
    completionDate: "2028-01-01", handoverDate: "2028-03-01",
  }, ASOF, "DE")!;
  assert.ok(m, "Germany has a holding period");
  /* THE DAY AFTER THE ANNIVERSARY, and this assertion said the anniversary.
     §187(1) BGB does not count the day of the contract and §188(2) ends the
     period at the end of the day that corresponds to it — so a sale on 28 May
     2036 is still inside the ten years, and the milestone is the 29th. The test
     agreed with the bug, on the largest figure in the app. */
  assert.equal(m.on, "2036-05-29", "ten years from the contract, passed the day after");
  assert.equal(m.reached, false);
  assert.ok(m.daysAway > 0);

  // No contract date means no date, rather than falling back to another one,
  // and the reason names the date that is missing.
  assert.match(
    holdingReading({ countryCode: "DE", contractDate: null, handoverDate: "2028-03-01" }, ASOF, "DE").withheld ?? "",
    /contract date/,
  );
  assert.equal(
    holdingMilestone({ countryCode: "DE", contractDate: null, handoverDate: "2028-03-01" }, ASOF, "DE"),
    undefined,
    "handover must not be substituted for the contract date",
  );
});

test("a period already passed reports as reached rather than as a negative countdown", () => {
  const m = holdingMilestone({ countryCode: "DE", contractDate: "2010-01-01" }, ASOF, "DE")!;
  assert.equal(m.reached, true);
  assert.ok(m.daysAway < 0);
  assert.equal(m.on, "2020-01-02", "the day after the anniversary, here too");
});

test("A SERVICE CHARGE IS A RUNNING COST, so it never reaches the cost base", () => {
  /* The failure khipu-private#18 named: `other` is filed as ACQUISITION, so recording a
     monthly condomínio or Hausgeld under it would inflate what the property cost
     a little more every month, for as long as it is owned. `property-tax` was the
     only running kind that fitted the shape and it is wrong about who levies it —
     a reader searching their statements for one will not find it under the
     other's word. Hence a kind of its own. */
  assert.equal(purposeOf("service-charge"), "running");
  assert.equal(purposeOf("property-tax"), "running", "still separate, and still public");
  // The trap this guards, stated: the fallback is acquisition on purpose.
  assert.equal(purposeOf("other"), "acquisition");
});

test("the two jurisdictions with buildings name the local word for it", () => {
  /* Detection is by statutory or colloquial word and those are LOCAL — "service
     charge" matches nothing in a German or Brazilian statement. A pack without
     the word gets no proposals, which is silence working rather than a gap. */
  for (const [code, word] of [["DE", "hausgeld"], ["BR", "condominio"]] as const) {
    const [hit] = matchCostPattern(code, `ABBUCHUNG ${word.toUpperCase()} 04/2026`);
    assert.equal(hit?.kind, "service-charge", `${code} does not recognise ${word}`);
  }
  // And a country with no template says nothing rather than guessing.
  assert.equal(matchCostPattern("GB", "Service charge Q2").length, 0);
});

test("KAUFNEBENKOSTEN IS AN ACQUISITION COST, and must not match the running one", () => {
  /* Patterns are matched as SUBSTRINGS, and the commonest German word for a
     monthly service charge — "Nebenkosten" — sits inside "Kaufnebenkosten",
     which means the incidental costs of BUYING. Using the short form filed a
     purchase fee as a running cost and understated the cost base, which is
     precisely the failure `service-charge` was added to prevent, arriving from
     the other direction. */
  assert.equal(
    matchCostPattern("DE", "KAUFNEBENKOSTEN NOTAR").some((m) => m.kind === "service-charge"),
    false,
    "a purchase cost matched the running kind",
  );
  // The words that are safe still work.
  assert.equal(matchCostPattern("DE", "HAUSGELD 04/2026")[0]?.kind, "service-charge");
});

test("every pack that exists is internally coherent", () => {
  // Cheap structural check, so a new country cannot be added half-written.
  for (const j of JURISDICTIONS) {
    const pack = j.property;
    if (!pack) continue;
    assert.ok(pack.reviewedYear >= 2020, `${j.code}: undated pack`);
    assert.ok(pack.brief.length > 80, `${j.code}: brief too thin to be useful`);
    assert.ok(pack.costs.length > 0, `${j.code}: a pack with no costs says nothing`);
    for (const c of pack.costs) {
      assert.ok(costKind(c.kind), `${j.code}/${c.kind}: refines a kind the core does not define`);
      assert.ok(c.localName.length > 0, `${j.code}/${c.kind}: a pack exists to give a local name`);
      assert.ok(c.note.length > 20, `${j.code}/${c.kind}: unexplained`);
      /* PRICEABLE ONLY IF IT IS A PURCHASE COST. This invariant exists to stop a
         half-written template reaching the suggestion list with no figure. A
         RECURRING charge is not priced off the purchase price at all —
         Grundsteuer is assessed on the Grundsteuerwert, IPTU on the município's
         own valuation — and it is deliberately kept out of the suggestions for
         exactly that reason. Requiring a percentage of the price from it would
         be requiring a number that does not exist. */
      if (purposeOf(c.kind) !== "running" && !c.recurring) {
        assert.ok(
          c.byRegion || c.ratePct != null || c.typicalPctRange,
          `${j.code}/${c.kind}: neither a rate, a range nor regional — nothing to show`,
        );
      }
      if (c.byRegion) {
        assert.ok(pack.regions.length > 0, `${j.code}/${c.kind}: regional but no regions listed`);
      }
    }
    for (const r of pack.regions) {
      assert.ok(r.transferTaxPct > 0 && r.transferTaxPct < 20, `${j.code}/${r.code}: implausible rate`);
    }
    if (pack.holdingPeriod) {
      assert.ok(["contract", "completion", "handover"].includes(pack.holdingPeriod.from));
      assert.ok(pack.holdingPeriod.years > 0);
    }
  }
});

/* ---------------------------------------------------------------------------
   Structure is core; only figures are local.
--------------------------------------------------------------------------- */

test("the cost dropdown is never empty, whatever country you are in", () => {
  /* The rule this holds: silence is about FIGURES. With the kinds living on the
     packs, an unresearched country got an empty list and the reader typed the
     kind by hand — so `kind` drifted into "stamp-duty", "stamp duty", "SDLT",
     and nothing could group or total across properties again. */
  for (const code of [null, "XX", "GB", "JP"]) {
    const options = costKindOptions(code);
    assert.equal(options.length, COST_KINDS.length, `${code} got a short list`);
    assert.ok(options.every((o) => o.label.length > 0));
  }
});

test("a pack renames the lines, it does not change what they are", () => {
  const neutral = costKindOptions("GB").find((o) => o.key === "transfer-tax")!;
  const de = costKindOptions("DE").find((o) => o.key === "transfer-tax")!;
  const br = costKindOptions("BR").find((o) => o.key === "transfer-tax")!;

  assert.equal(neutral.label, "Transfer tax", "no pack means the neutral name");
  assert.equal(de.label, "Grunderwerbsteuer");
  assert.equal(br.label, "ITBI");
  // Same kind, same purpose, three names.
  assert.equal(new Set([neutral.purpose, de.purpose, br.purpose]).size, 1);
  assert.equal(de.purpose, "acquisition");
});

test("whether a cost is capitalised is core, and no jurisdiction may vary it", () => {
  /* Registering a lender's charge buys no asset in any legal system. When this
     lived on the pack templates, a property in an unresearched country conveyed
     no purpose at all and every cost silently defaulted to acquisition —
     overstating what the property cost, and therefore net worth. */
  assert.equal(purposeOf("loan-security"), "financing");
  assert.equal(purposeOf("loan-fee"), "financing");
  assert.equal(purposeOf("transfer-tax"), "acquisition");
  assert.equal(purposeOf("notary"), "acquisition");

  /* Every pack template that reaches a screen resolves its purpose through the
     core, so none can disagree. Running charges are absent from this list by
     design — a separate test pins that — so they are checked directly rather
     than through it, which is what the assertion was always really about. */
  for (const j of JURISDICTIONS) {
    const suggested = suggestedCosts(j.code, null, 100_000);
    for (const c of j.property?.costs ?? []) {
      const shown = suggested.find((x) => x.kind === c.kind);
      if (purposeOf(c.kind) === "running" || c.recurring) {
        assert.equal(shown, undefined, `${j.code}/${c.kind}: a recurring charge was suggested`);
        continue;
      }
      assert.equal(
        shown?.purpose, purposeOf(c.kind),
        `${j.code}/${c.kind}: pack and core disagree about purpose`,
      );
    }
  }
});

test("an unrecognised kind is treated as acquisition, which is the safer wrong answer", () => {
  /* Of the two ways to be wrong: calling a financing cost an acquisition cost
     overstates the asset, while the reverse would drop a real cost out of it
     entirely. Neither is good; one is recoverable by looking at the property. */
  assert.equal(purposeOf("something-nobody-defined"), "acquisition");
  assert.equal(costKind("something-nobody-defined"), undefined);
});

test("a cost is recognised in a bank description only where a pack says how", () => {
  // Statutory names, not guesses — and they match nothing outside their country.
  assert.equal(matchCostPattern("DE", "Finanzamt Musterstadt Grunderwerbsteuer 26")[0]?.kind, "transfer-tax");
  assert.equal(matchCostPattern("DE", "NOTAR DR SCHMIDT KAUFVERTRAG")[0]?.kind, "notary");
  assert.equal(matchCostPattern("DE", "Grundschuld Bestellung")[0]?.kind, "loan-security");
  assert.equal(matchCostPattern("BR", "PAGAMENTO ITBI PREFEITURA")[0]?.kind, "transfer-tax");

  // No pack, no detection — silence working correctly rather than a gap.
  assert.equal(matchCostPattern("GB", "HMRC Stamp Duty Land Tax")[0]?.kind, undefined);
  assert.equal(matchCostPattern(null, "Grunderwerbsteuer")[0]?.kind, undefined);
  // And a description that matches nothing is undefined, never a best guess.
  assert.equal(matchCostPattern("DE", "REWE MARKT GMBH")[0]?.kind, undefined);
});

test("GRUNDSTEUER AND GRUNDERWERBSTEUER ARE NOT THE SAME COST", () => {
  /* Four letters apart and treated entirely differently. Grunderwerbsteuer is a
     one-off duty on the transfer and is part of what the property cost;
     Grundsteuer is an annual charge on owning it and is not. Getting them the
     wrong way round either inflates the cost base every year or hides a
     five-figure acquisition cost.

     A bank line is worded like "Finanzamt Musterstadt — 000/000/00000
     Grunderwerbsteuer 26 0 5 2025", so this is not a theoretical collision. */
  const duty = matchCostPattern("DE", "Finanzamt Musterstadt — 000/000/00000 Grunderwerbsteuer 26");
  assert.equal(duty[0]?.kind, "transfer-tax", "the real row is still the one-off duty");
  assert.ok(
    !duty.some((m) => m.kind === "property-tax"),
    "and the annual charge is not also matched by it",
  );

  const annual = matchCostPattern("DE", "Finanzamt Musterstadt Grundsteuer 2026");
  assert.equal(annual[0]?.kind, "property-tax");
  assert.ok(
    !annual.some((m) => m.kind === "transfer-tax"),
    "and the annual charge does not read as the transfer duty",
  );
  assert.equal(purposeOf("property-tax"), "running", "which is the whole difference");
  assert.equal(purposeOf("transfer-tax"), "acquisition");
});

test("Brazil's annual charge is IPTU, and it is not ITBI", () => {
  assert.equal(matchCostPattern("BR", "PREFEITURA IPTU 2026 COTA UNICA")[0]?.kind, "property-tax");
  assert.equal(matchCostPattern("BR", "PAGAMENTO ITBI PREFEITURA")[0]?.kind, "transfer-tax");
});

test("FINANZAMT AND IMMOBILIE ARE NOT PATTERNS, AND MUST NOT BECOME ONE", () => {
  /* This test exists so a later well-meaning change cannot quietly add them.

     `finanzamt` shows up in several unrelated lines: one is the transfer duty,
     the others are the tax office doing something else entirely. It is the German tax authority in
     general, not a property charge, so a pattern on it would propose income tax
     as an acquisition cost — the misfiling this whole design exists to avoid.

     `immobilie` turns up in a landlord's name, as "Muster Immobilien-Service
     GMBH", a small service charge categorised as RENT. A pattern on it would propose somebody's rent as a cost
     of the property they own. */
  for (const forbidden of ["finanzamt", "immobilie"]) {
    for (const j of JURISDICTIONS) {
      for (const cost of j.property?.costs ?? []) {
        assert.ok(
          !(cost.patterns ?? []).includes(forbidden),
          `${j.code} added "${forbidden}" as a pattern for ${cost.kind} — see the reason above`,
        );
      }
    }
  }

  // And the bare words still match nothing, which is what makes the rule hold.
  assert.deepEqual(matchCostPattern("DE", "Finanzamt Musterstadt i.A.d. Finanzamter der Region"), []);
  assert.deepEqual(matchCostPattern("DE", "Muster Immobilien-Service GMBH"), []);
});

test("no pattern matches an ordinary rent payment", () => {
  /* The reader's rent is the single largest recurring charge in their history.
     A pattern that caught it would propose it as a cost of the property they
     own, every month. */
  for (const rent of [
    "Muster Immobilien-Service GMBH", "Miete Wohnung", "Rent March", "Vonovia SE",
    "Deutsche Wohnen", "aluguel apartamento",
  ]) {
    for (const code of ["DE", "BR"]) {
      assert.deepEqual(
        matchCostPattern(code, rent), [],
        `${code} proposed "${rent}" as a property cost`,
      );
    }
  }
});

test("a recurring charge is never offered as a suggested PURCHASE cost", () => {
  /* Suggested costs prefill the form a reader opens while recording a purchase.
     A pack now also carries annual charges so that detection can recognise them,
     and offering one here would invite it into `atCost`, where it would inflate
     the cost base a little more every year. */
  for (const code of ["DE", "BR"]) {
    const suggested = suggestedCosts(code, null, 400_000);
    assert.ok(suggested.length > 0, `${code} suggested nothing at all`);
    assert.ok(
      suggested.every((sug) => purposeOf(sug.kind) !== "running"),
      `${code} suggested a running cost as part of buying: `
      + suggested.filter((sug) => purposeOf(sug.kind) === "running").map((sug) => sug.kind).join(", "),
    );
  }
});
