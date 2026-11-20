import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INSTRUMENTS, hasStrike, instrumentLabel, isInstrumentKind, summariseGrants,
  type Grant,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   What a pile of Grants adds up to, before anything has a price.

   THE ONLY FIGURE THIS SLICE CAN DEFEND IS A COUNT, and that is the point of
   leading with one. A private company has no market and no quote, so every euro
   figure in this section is conditional on an assumption the reader has not been
   asked for yet — but "how many Units do I hold" is a fact about a contract, and
   it is one nobody can answer today without opening four PDFs.

   PURE, AND OVER LITERAL GRANTS. `lib/equity.ts` reads no clock and no database:
   everything here is a function of what was recorded, so a case is a literal and
   a failure names the arithmetic rather than the fixture. Prior art for the
   shape: `lots.ts`, `verdict.ts`, `coverage.ts`.

   A UNIT IS NOT A SHARE and the totals here are deliberately UNITS. An RSU
   becomes a share, a VSOP never does, and a total that called both "shares"
   would make a phantom plan read as ownership — `GLOSSARY.md § Employer equity`
   is the vocabulary and it is load-bearing rather than decorative.
--------------------------------------------------------------------------- */

let seq = 0;
/** A Grant with only the fields a case cares about spelled out. */
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq,
    employerId: 1,
    employer: "Acme GmbH",
    kind: "vsop",
    units: 1_000,
    grantedOn: "2024-01-15",
    currency: "EUR",
    strike: 1.5,
    hurdle: null,
    note: null, leftOn: null,
    // Vesting is khipu-private#49's subject and irrelevant to a unit count; every case here
    // is about what a pile of grants adds up to before any schedule exists.
    vesting: null,
    stated: [],
    // khipu-private#51's fields. Every case in this file is about a LIVE grant that has paid
    // nothing; `equity-history.test.ts` is where the other four states are.
    state: "live" as const, stateReason: null, liquidations: [],
    ...over,
  };
}

test("no grants is a stated nothing, not a throw and not a dash", () => {
  /* A COUNT OF NOTHING IS 0, which is the third case AGENTS.md § A FIGURE THAT IS
     NOT THERE names and the one that gets missed: "nothing yet" and "unknown" are
     different facts, and only one of them is withheld. The section knows perfectly
     well that the reader holds no grants. */
  assert.deepEqual(summariseGrants([]), { grants: 0, units: 0, employers: 0 });
});

test("units are summed across grants, and the grants are counted", () => {
  const s = summariseGrants([
    grant({ units: 10_000 }),
    grant({ units: 2_400 }),
  ]);
  assert.equal(s.units, 12_400);
  assert.equal(s.grants, 2);
});

test("employers are counted distinctly, so four grants at one employer is one", () => {
  /* THE FAILURE THIS CATCHES IS A PLAUSIBLE ONE. Counting rows instead of
     employers reports "4 employers" to somebody who has worked at one company and
     been granted four times, which is the normal shape of a tech career and the
     first thing a reader would notice was wrong. */
  const s = summariseGrants([
    grant({ employerId: 7 }), grant({ employerId: 7 }),
    grant({ employerId: 7 }), grant({ employerId: 7 }),
  ]);
  assert.equal(s.employers, 1);
  assert.equal(s.grants, 4);
});

test("grants across several employers count each employer once", () => {
  const s = summariseGrants([
    grant({ employerId: 1, units: 500 }),
    grant({ employerId: 2, units: 500 }),
    grant({ employerId: 2, units: 250 }),
  ]);
  assert.deepEqual(s, { grants: 3, units: 1_250, employers: 2 });
});

test("units of different instruments still add up, because a unit is a unit", () => {
  /* DELIBERATE, AND WORTH A TEST RATHER THAN AN ASSUMPTION. Summing a VSOP's units
     with an RSU's would be indefensible if this were money — the two are worth
     different things and one of them is not a share at all. It is defensible as a
     COUNT, which is exactly why the hero is a count and says "units". */
  const s = summariseGrants([
    grant({ kind: "vsop", units: 3_000 }),
    grant({ kind: "rsu", units: 400, strike: null }),
    grant({ kind: "esop", units: 600 }),
  ]);
  assert.equal(s.units, 4_000);
});

test("a fractional unit count survives, rather than being rounded into the total", () => {
  // Rare, and real: some plans grant a percentage of a pool rather than a count.
  const s = summariseGrants([grant({ units: 12.5 }), grant({ units: 0.25 })]);
  assert.equal(s.units, 12.75);
});

test("the three instruments are the three, and each says whether a strike applies", () => {
  assert.deepEqual(INSTRUMENTS.map((i) => i.key), ["vsop", "esop", "rsu"]);

  /* AN RSU HAS NO STRIKE and that is not a form preference, it is what the
     instrument is: an RSU becomes a share outright, where a VSOP and an ESOP are
     both measured against a price the holder must beat. The form reads this rather
     than hardcoding a special case. */
  assert.equal(hasStrike("vsop"), true);
  assert.equal(hasStrike("esop"), true);
  assert.equal(hasStrike("rsu"), false);
});

test("an instrument kind is one of three words, and anything else is refused", () => {
  /* A KIND ARRIVES FROM A FORM, so it is checked rather than trusted. Left
     unchecked it reaches the database as free text and every reader downstream
     grows a branch for a value nobody meant to create. */
  assert.equal(isInstrumentKind("vsop"), true);
  assert.equal(isInstrumentKind("rsu"), true);
  assert.equal(isInstrumentKind("VSOP"), false, "the stored spelling is lower case");
  assert.equal(isInstrumentKind("option"), false, "options are a later spec, not a kind");
  assert.equal(isInstrumentKind(""), false);
});

test("every instrument has a label, and it is the instrument's own name", () => {
  // Shown on screen, so "VSOP" rather than "vsop" — and never "shares".
  assert.equal(instrumentLabel("vsop"), "VSOP");
  assert.equal(instrumentLabel("rsu"), "RSU");
  for (const i of INSTRUMENTS) {
    assert.ok(i.label.trim().length > 0, `${i.key} has no label`);
    assert.ok(!/share/i.test(i.blurb.replace(/becomes a share/i, "")),
      `${i.key}'s blurb calls a unit a share`);
  }
});
