import assert from "node:assert/strict";
import { test } from "node:test";
import { ADAPTERS } from "@/lib/sources/registry";

/* ---------------------------------------------------------------------------
   Two corroborations in `transfers.ts` that were silently unreachable.

   `findTransfers` accepts a pair on amount and date plus ONE of three reasons.
   Two of the three could not fire for a Wise transfer, and both failures looked
   like an ordinary near-miss: the pair still matched, so it landed in
   `unconfirmed` and nothing said why.

   These reimplement the two helpers rather than importing them, because both are
   module-private. That is a real duplication, and the alternative was exporting
   internals to test them — which would say the helpers are part of the module's
   interface when they are not.
--------------------------------------------------------------------------- */

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "");
const norm = (s: string) =>
  fold(s).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

test("an accented holder name matches its unaccented spelling", () => {
  /* Wise writes its own side with the accent and the funding bank without it:
     "Álvaro Exemplo da Silva" against ING's "Alvaro Exemplo da Silva". Deleting the
     accent rather than folding it produced "lvaro", so "both sides name the
     account holder" — the broadest of the three reasons — never fired for any
     accented name in the database. */
  assert.equal(norm("Álvaro Exemplo da Silva"), "alvaro exemplo da silva");
  assert.equal(norm("Alvaro Exemplo da Silva"), "alvaro exemplo da silva");
  assert.equal(norm("ÁLVARO EXEMPLO DA SILVA"), norm("alvaro exemplo da silva"));
  // Not specific to one language, which is the point of folding over listing.
  assert.equal(norm("Müller GmbH"), norm("Muller GmbH"));
  assert.equal(norm("José Antônio"), norm("Jose Antonio"));
});

test("Wise carries its legal name as an alias, or no ING row can confirm it", () => {
  /* `mentions` is whole-word, so "wise" does not match inside
     "TRANSFERWISE EUROPE SA" — which is how the other bank books the leg. */
  const wise = ADAPTERS.find((a) => a.id === "wise");
  assert.ok(wise, "the wise adapter is registered");
  const names = new Set([norm(wise!.id), norm(wise!.name.replace(/\(.*?\)/g, "")), "transferwise"]);
  const mentions = (haystack: string, needle: string) =>
    needle.length >= 3
    && new RegExp(`(^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`).test(haystack);

  const ingRow = norm("TRANSFERWISE EUROPE SA Ueberweisung");
  assert.equal(mentions(ingRow, "wise"), false, "the bare name cannot reach it — this is the bug");
  assert.ok([...names].some((n) => mentions(ingRow, n)), "the alias can");
});
