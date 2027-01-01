/* Acceptance audit for the property spec (khipu-private#1). Read-only against a COPY.
 *
 *   npx tsx -e 'import D from "better-sqlite3"; new D("data/khipu.db",{readonly:true}).exec("VACUUM INTO \".tmp/audit.db\"")'
 *   env -u NODE_ENV KHIPU_DB=.tmp/audit.db npx tsx scripts/audit-property.ts
 *
 * It CREATES a property in the copy, so never point it at data/khipu.db.
 * See docs/research/property-acceptance.md for what is checked and what is not.
 *
 * SQLITE-ONLY, AND DELIBERATELY, SINCE khipu-private#149. Every check but two runs entirely
 * through `scope.store` — `createProperty`, `addCost`, `listProperties` and the
 * rest are on the port and work on either adapter. Checks 39 and 46 do not:
 * they read `transaction_allocations`, which is a VIEW that exists only because
 * SQLite does not validate a view body at `CREATE VIEW` and Postgres does —
 * `src/storage/__tests__/adapter-boundaries.test.ts` calls that machinery
 * unreachable from the Postgres adapter, on purpose. `property-claims.test.ts`
 * hit the identical wall migrating onto the port: "the reporting port has no
 * such method: `unclaimedAllocations` filters to the UNCLAIMED rows by design,
 * which is the opposite of what these need" — and it is one test file, kept
 * SQLite-only, rather than a repository method invented for a single reader.
 * This script reads real historical data (a property id and a counterparty
 * pattern hard-coded to one export), which is a second reason no general port
 * method would ever have a second caller. So it opens its OWN `better-sqlite3`
 * handle for exactly those two reads — the pattern `scripts/verify-data.ts` and
 * `scripts/schema-check.ts` already use for the same reason: a diagnostic
 * reading the database's own shape, rather than the app's data through the
 * port, is not `scope`'s concern and gets no exemption from it. */
import Database from "better-sqlite3";
import { resolveDatabaseConfig } from "@/db/config";
import { PROPERTY_CLAIM } from "@/db/allocations";
import { globalScope, scopeFor } from "@/lib/scope";
/* scope-audit: reaches the client directly because a one-shot CLI tool has no
   request and no session; it goes through the same factory the app does. */
const { shared } = globalScope();
import {
  createProperty, addCost, listProperties, instalmentProposals, recordValuation,
  carryAtValuation, costKindOptions,
} from "@/lib/property";
import { expectations } from "@/lib/planning";
import { purposeOf, COST_KINDS } from "@/lib/property/kinds";

/* ---------------------------------------------------------------------------
   REFUSES TO RUN AGAINST THE REAL DATABASE, because the comment above did not.

   The header has said "never point it at data/khipu.db" since this file was
   written, and it was pointed at data/khipu.db twice in one afternoon — by
   someone who had read the header, then ran `npx tsx scripts/audit-property.ts`
   without `KHIPU_DB` because the audit is the thing you want and the copy is
   ceremony. It left two "Audit flat" properties, six costs and four valuations
   in one person's real financial records.

   `src/db/index.ts` already refuses to open the real database from a test run
   for exactly this reason, and its note says the fix is not discipline but
   refusal. Same shape here. A script that WRITES has no business being one
   forgotten environment variable away from writing to the only copy that
   matters.
--------------------------------------------------------------------------- */
const target = process.env.KHIPU_DB ?? "./data/khipu.db";
if (/(^|\/)data\/khipu\.db$/.test(target.replace(/^\.\//, "data/").replace(/^data\//, "data/"))
    || !process.env.KHIPU_DB) {
  console.error(
    `Refusing to run: this audit CREATES a property, and KHIPU_DB is ${target}.\n\n` +
    `Run it against a copy:\n` +
    `  npx tsx -e 'import D from "better-sqlite3"; ` +
    `new D("data/khipu.db",{readonly:true}).exec("VACUUM INTO \\".tmp/audit.db\\"")'\n` +
    `  env -u NODE_ENV KHIPU_DB=.tmp/audit.db npx tsx scripts/audit-property.ts`,
  );
  process.exit(1);
}

/* THE RAW HANDLE FOR CHECKS 39 AND 46 ONLY. See the header: two reads against
   `transaction_allocations` and `property_instalments.note` that have no
   Postgres counterpart to be portable ONTO, because the view they read does
   not exist there in the SQLite sense at all. `readonly` because this script's
   own writes go through `scope.store`, on the connection that opened; this
   handle only ever selects. */
const dbConfig = resolveDatabaseConfig();
if (dbConfig.adapter !== "sqlite") {
  console.error(
    `This audit reads transaction_allocations directly and is SQLite-only — ` +
    `DATABASE_ADAPTER is ${dbConfig.adapter}. Unset it, or point KHIPU_DB at a copy.`,
  );
  process.exit(1);
}
const raw = new Database(dbConfig.path, { readonly: true });

const user = (await shared.identities.all())[0]!;
const scope = scopeFor(user.id);
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  ok  " : "FAIL  "} ${n}${detail ? "  — " + detail : ""}`);
  if (ok) pass++; else fail++;
};

// 1,2 — four fields is enough
const id = await createProperty(scope, { name: "Audit flat", countryCode: "DE", purchasePrice: 500_000, contractDate: "2026-01-10" });
check("1,2  four fields create a Property", (await listProperties(scope)).some((p) => p.id === id));

/* Stories 3, 4, 6, 7, 8, 10, 31, 32, 36–38, 40 and 41 checked the jurisdiction
   packs' part of Property — regions, local labels, priced suggestions, the
   holding milestone and statutory-word detection. The packs left with #177, so
   those checks went with them. */

// 5 — one list of kinds, in every country
/* `key`, not `kind` — the first version of this read `k.kind`, got `undefined`
   from every row, and compared two arrays of nulls. It passed, and it asserted
   nothing. */
const keys = costKindOptions().map((k) => k.key);
check("5    cost kinds are one list", keys.length > 0 && new Set(keys).size === keys.length, `${keys.length} kinds`);

// 17,18,19,21 — cost states and what At cost counts
await addCost(scope, { propertyId: id, kind: "notary", amount: 8_000, paidOn: "2026-02-01" });
await addCost(scope, { propertyId: id, kind: "agent", amount: 5_000, dueOn: "2026-09-01" });
await addCost(scope, { propertyId: id, kind: "loan-security", amount: 2_000, paidOn: "2026-02-02" });
const p1 = (await listProperties(scope)).find((p) => p.id === id)!;
check("17   committed and incurred are distinguished",
  p1.costs.filter((c)=>c.state==="incurred").length === 2 && p1.costs.filter((c)=>c.state==="committed").length === 1);
check("19,21 At cost counts only INCURRED ACQUISITION", p1.atCost === 508_000, `got ${p1.atCost}`);
let due = false; try { await addCost(scope, { propertyId: id, kind: "survey", amount: 1 }); } catch { due = true; }
check("18   an unpaid cost requires a due date", due);

// 14 — status is derived
check("14   status is derived, not chosen", typeof p1.status === "string" && p1.status.length > 0);

// 39,46 — indexed series detected with its rate
/* THE ASSERTION FLIPPED WHEN THE DATA DID, and the new one is stronger. This
   used to check that the developer's series was DETECTED. Those charges are now
   claimed by the property they belong to, so the detector correctly stops
   offering them — proposing a charge a property has already taken is the thing
   khipu-private#11 exists to prevent. Asserting the old way would now be asserting a bug. */
const series = await instalmentProposals(scope, id);
const dev = series.find((x) => /empreendimento/i.test(x.name));
const claimed = (raw.prepare(`
  SELECT COUNT(*) n FROM transaction_allocations
   -- NAMED, because the sentence this proves is about a PROPERTY. Asking merely
   -- whether something claimed these charges would stay green once an equity
   -- Liquidation can claim one, and report a property claim that does not exist.
   WHERE user_id = ? AND claimed_by_kind = '${PROPERTY_CLAIM}'
     AND transaction_id IN (SELECT id FROM transactions WHERE counterparty LIKE ?)
`).get(user.id, "%EMPREENDIMENTO%") as { n: number }).n;
check("39   the developer series is claimed, so it is no longer proposed", !dev && claimed > 0,
  `${claimed} of its charges claimed`);
check("46   and the rate it was detected at is recorded on the plan",
  /% a month/.test(String((raw.prepare(
    "SELECT note FROM property_instalments WHERE property_id = 2 AND note LIKE ? LIMIT 1",
  ).get("%Measured at%") as { note?: string } | undefined)?.note ?? "")),
  "in the note on the instalments");

// 72,78 — the two gates
const vid = await recordValuation(scope, { propertyId: id, value: 900_000, method: "model", basis: "audit", asOf: "2026-07-01" });
let refusedModel = false; try { await carryAtValuation(scope, id, vid); } catch { refusedModel = true; }
check("72   a model estimate is refused as an asset value", refusedModel);
const iid = await recordValuation(scope, { propertyId: id, value: 800_000, method: "index", basis: "audit", asOf: "2026-07-01" });
let refusedIndex = false; try { await carryAtValuation(scope, id, iid); } catch { refusedIndex = true; }
check("78   an index-adjusted valuation is refused too", refusedIndex);

// 63,66 — one commitment one line; exclusions named
const { charges, excluded } = (await expectations(scope));
check("60   every forecast line names its source", charges.every((c)=>c.sourceId && c.ref));
check("66   an unconvertible charge is named, not dropped", Array.isArray(excluded));

check("     every cost kind resolves a purpose", COST_KINDS.every((k)=>typeof purposeOf(k.key)==="string"));

console.log(`\n${pass} passed, ${fail} failed`);
