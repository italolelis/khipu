import assert from "node:assert/strict";
import { test } from "node:test";
import { moneyFigure, numberFigure, withheld, FigureError } from "@/api/figure";
import { assertNoHoles, holesIn } from "./figure-guard";

/* ---------------------------------------------------------------------------
   THE DOMAIN-TO-WIRE FIGURE MAPPER (ADR-0009). Every later figure uses it, so
   this pins the three things a caller can get wrong: a number that is not one,
   a reason that is empty, and a currency that went missing.
--------------------------------------------------------------------------- */

test("A KNOWN MONEY FIGURE CARRIES ITS CURRENCY AND DEFAULTS TO REPORTED", () => {
  assert.deepEqual(moneyFigure(41250.1, "EUR"), {
    status: "KNOWN", value: { amount: 41250.1, currency: "EUR" }, provenance: "REPORTED",
  });
});

test("A DERIVED FIGURE NAMES WHAT IT WAS WORKED OUT FROM, AND A REPORTED ONE NAMES NOTHING", () => {
  const f = moneyFigure(5, "EUR", { derivedFrom: ["Broker cash"] });
  assert.deepEqual(f, {
    status: "KNOWN", value: { amount: 5, currency: "EUR" }, provenance: "DERIVED", derived_from: ["Broker cash"],
  });
  assert.ok(!("derived_from" in moneyFigure(5, "EUR", { derivedFrom: [] })));
});

test("A WITHHELD FIGURE CARRIES ITS REASON AND NO VALUE", () => {
  assert.deepEqual(moneyFigure({ withheld: "no exchange rate is stored for CHF" }, "EUR"), {
    status: "WITHHELD", reason: "no exchange rate is stored for CHF",
  });
  assert.deepEqual(numberFigure({ withheld: "there are no assets to measure debt against" }), {
    status: "WITHHELD", reason: "there are no assets to measure debt against",
  });
});

test("A VALUE THAT IS NOT A NUMBER IS WITHHELD WITH A REASON, NEVER SENT", () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const f of [moneyFigure(bad, "EUR"), numberFigure(bad)]) {
      assert.equal(f.status, "WITHHELD");
      assert.match(f.status === "WITHHELD" ? f.reason : "", /not a finite number/);
      assertNoHoles(f);
    }
  }
  // Negative zero would print as "-0".
  const zero = moneyFigure(-0, "EUR");
  assert.ok(zero.status === "KNOWN" && Object.is(zero.value.amount, 0));
});

test("AN EMPTY REASON, A MISSING CURRENCY OR A MISSING VALUE IS A BUG AND THROWS", () => {
  assert.throws(() => withheld("  "), FigureError);
  assert.throws(() => moneyFigure({ withheld: "" }, "EUR"), FigureError);
  assert.throws(() => moneyFigure(1, ""), FigureError);
  assert.throws(() => moneyFigure(undefined as unknown as number, "EUR"), FigureError);
  assert.throws(() => numberFigure(null as unknown as number), FigureError);
});

test("THE GUARD ITSELF CATCHES EACH WAY A FIGURE GOES MISSING", () => {
  assert.equal(holesIn({ a: { b: null } }).length, 1);
  assert.equal(holesIn({ a: undefined }).length, 1);
  assert.equal(holesIn({ a: [NaN, Infinity] }).length, 2);
  assert.equal(holesIn({ f: { status: "WITHHELD", reason: " " } }).length, 1);
  assert.equal(holesIn({ f: { status: "WITHHELD", reason: "why" }, n: 0, s: "", ok: false }).length, 0);
  // An identifier invented for a source that had none: `id: 0`, `security_id: ""`.
  assert.equal(holesIn({ items: [{ id: 0, security_id: "" }] }).length, 2);
  assert.equal(holesIn({ id: 7, security_id: "US123", count: 0 }).length, 0);
});
