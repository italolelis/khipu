import assert from "node:assert/strict";
import { test } from "node:test";
import { GERMANY, JURISDICTIONS } from "@/lib/tax/jurisdictions";

/* ---------------------------------------------------------------------------
   THE FORMS HALF OF THE JURISDICTION PACKS, as declared data (#46, ADR-0036).

   Two claims. Germany is the only pack with forms, and it declares the four
   its residents' investments and lettings reach; every other pack is silent,
   so its readers are told there are no forms rather than handed Germany's.
   And every pack's declaration is internally consistent: a line names a form
   that exists, a year's map numbers only lines that exist, and keys are unique.
   The second is what keeps a later slice, adding lines as data, from shipping
   a line under a form nobody declared or a number for a line that is not there.
--------------------------------------------------------------------------- */

test("Germany declares Anlage KAP, KAP-INV, SO, V and N, and every other pack is silent", () => {
  assert.deepEqual(GERMANY.forms?.forms.map((f) => f.key), ["KAP", "KAP-INV", "SO", "V", "N"]);
  assert.deepEqual(GERMANY.forms?.forms.map((f) => f.reading), ["investments", "investments", "investments", "property", "employment"]);
  for (const j of JURISDICTIONS.filter((x) => x.code !== "DE")) {
    assert.equal(j.forms, undefined, `${j.code} declares forms it was never researched for`);
  }
});

test("a joint account defaults to half each, with the statute that presumes it", () => {
  assert.equal(GERMANY.forms?.jointAccountShare.share, 0.5);
  assert.match(GERMANY.forms?.jointAccountShare.authority ?? "", /BGB/);
});

test("securities and crypto are matched first in, first out within each account", () => {
  const m = GERMANY.forms!.matching;
  assert.deepEqual([m.security?.order, m.security?.scope], ["FIFO", "ACCOUNT"]);
  assert.deepEqual([m.crypto?.order, m.crypto?.scope], ["FIFO", "ACCOUNT"]);
});

test("every pack's forms half is consistent: lines under declared forms, maps over declared lines, keys unique", () => {
  for (const j of JURISDICTIONS) {
    const f = j.forms;
    if (!f) continue;
    const forms = new Set(f.forms.map((x) => x.key));
    assert.equal(forms.size, f.forms.length, `${j.code}: a form key is declared twice`);
    const lines = new Set(f.lines.map((l) => l.key));
    assert.equal(lines.size, f.lines.length, `${j.code}: a line key is declared twice`);
    for (const l of f.lines) {
      assert.ok(forms.has(l.form), `${j.code}: line ${l.key} is on form ${l.form}, which is not declared`);
      assert.ok(l.rule.authority.trim(), `${j.code}: line ${l.key} cites no legal section`);
      assert.match(l.key, /^[a-z0-9-]+$/, `${j.code}: line key ${l.key} must be URL-safe`);
    }
    for (const [year, map] of Object.entries(f.lineMaps)) {
      for (const key of Object.keys(map)) {
        assert.ok(lines.has(key), `${j.code}: the ${year} map numbers ${key}, which is not a declared line`);
      }
    }
    for (const r of f.rates) assert.ok(r.authority.trim(), `${j.code}: rate ${r.key} ${r.year} cites nothing`);
  }
});

/* --- #43 certificate lines --- */
test("Zeilen 7, 8 and 37 to 39 (and Anlage N's wage lines) are copied from a certificate, and every certificate line names a document it rests on", () => {
  const f = GERMANY.forms!;
  assert.deepEqual(f.lines.filter((l) => l.figureFrom).map((l) => l.key), [
    "kap-domestic-income", "kap-domestic-share-gains",
    "kap-domestic-capital-gains-tax", "kap-domestic-solidarity", "kap-domestic-church-tax",
    /* #60: Anlage N's wage lines are the employer's Lohnsteuerbescheinigung, never derived. */
    "n-wages-gross", "n-wage-tax",
  ]);
  for (const j of JURISDICTIONS) {
    for (const l of j.forms?.lines ?? []) {
      if (!l.figureFrom) continue;
      const own = (j.forms!.documents[l.kind] ?? []).map((d) => d.key);
      assert.ok(own.includes(l.figureFrom), `${j.code}: ${l.key} is copied from ${l.figureFrom}, which is not among its documents`);
    }
  }
  const doc = f.documents["capital-income-domestic"]!.find((d) => d.key === "bank-tax-certificates");
  assert.match(doc?.label ?? "", /Tax certificate \(Steuerbescheinigung\)/);
});
/* --- end #43 certificate lines --- */
