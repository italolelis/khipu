#!/usr/bin/env tsx
/**
 * Does the AI valuation actually work against a real model?
 *
 *   npm run valuation:check -- <propertyId>
 *
 * khipu-private#13 was verified end to end except for the one thing only a live call can
 * prove, which khipu-private#18 item 5 recorded as the gap: that the model returns the
 * SCHEMA rather than prose, that `:online` search genuinely fires, and that the
 * validator survives a real reply rather than a fixture written to please it.
 *
 * THIS SPENDS MONEY — about two cents of the reader's OpenRouter credit, once
 * per run. It is a script and not a test for that reason: a suite that bills
 * somebody every time it runs is a suite people stop running. Re-run it when the
 * model list changes, which is the only time the answer can move.
 *
 * WRITES ONLY TO A COPY, BY CONSTRUCTION RATHER THAN BY INSTRUCTION. `KHIPU_DB`
 * names the SOURCE and is only ever read from; this copies it and repoints
 * `KHIPU_DB` at the copy before importing anything that opens a database. So
 * there is no wrong way to invoke it — unlike `audit-property.ts`, whose header
 * asked the reader not to point it at the real database and was ignored twice in
 * one afternoon. The assertion below is the backstop: if a static import ever
 * opens `@/db` before line 44, it stops rather than writing.
 */
import Database from "better-sqlite3";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE = process.env.KHIPU_DB ?? "./data/khipu.db";
const COPY = ".tmp/valuation-check.db";

if (!existsSync(SOURCE)) {
  console.error(`No database at ${SOURCE}.`);
  process.exit(1);
}

/* FIRST, BEFORE ANY DYNAMIC IMPORT. `@/db` opens KHIPU_DB at module evaluation
   and keeps the one connection, so anything imported before this line would hold
   the real database open for the rest of the run. */
mkdirSync(".tmp", { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) rmSync(`${COPY}${suffix}`, { force: true });
const source = new Database(SOURCE, { readonly: true });
source.exec(`VACUUM INTO '${COPY.replace(/'/g, "''")}'`);
source.close();
process.env.KHIPU_DB = COPY;

/* scope-audit: reaches the client directly because the import must happen
   AFTER the line above repointed KHIPU_DB at a throwaway copy. `@/db` opens its
   connection at module load, so a static import — including an indirect one via
   `globalScope` — would open the REAL financial database before this script got
   a chance to say otherwise. The dynamic import is the whole safety mechanism,
   not a style choice. */
/* THE SQLITE CLIENT, WHICH SINCE khipu-private#149 IS INSIDE THE ADAPTER. `@/db` no longer
   exports a query builder at all; this script needs the real handle to prove
   which FILE it opened, so it names the adapter that owns it. */
const { db } = await import("@/storage/sqlite/client");
if (realpathSync(db.$client.name) !== realpathSync(COPY)) {
  throw new Error(
    `Refusing to run: the connection opened ${db.$client.name}, not ${resolve(COPY)}.\n` +
    "Something imported @/db before this script repointed KHIPU_DB.",
  );
}

const { scriptScope } = await import("./_scope");
const { getCredentials } = await import("@/lib/sources/credentials");
const { getAiConfig } = await import("@/lib/ai/config");
const { getProfile, profileBrief } = await import("@/lib/profile");
const { listProperties } = await import("@/lib/property");
const { researchValuation } = await import("@/lib/ai/tasks");
const { validateValuation, valuationWorthOffering } = await import("@/lib/ai/validate");

const { scope, rest } = await scriptScope();
const wanted = Number(rest[0]);
const properties = await listProperties(scope);
const property = Number.isFinite(wanted)
  ? properties.find((p) => p.id === wanted)
  : properties[0];
if (!property) {
  console.error(`No such property. Available: ${properties.map((p) => p.id).join(", ") || "none"}`);
  process.exit(1);
}

const key = (await getCredentials(scope, "openrouter"))?.apiKey;
if (!key) {
  console.error("No OpenRouter key stored. Add one in Settings → AI.");
  process.exit(1);
}

/* THE ADDRESS IS NOT SENT. The action only sends it when the reader ticks a box,
   and this script has nobody to tick it — so it runs the private path, which is
   also the default and the one worth proving works. */
const parts = [
  property.use, property.name,
  property.areaSqm ? `${property.areaSqm} m²` : null,
  property.region ? `region ${property.region}` : null,
  `in ${property.countryCode}`,
  property.contractDate ? `bought ${property.contractDate}` : null,
].filter(Boolean).join(", ");

console.log(`\n  property ${property.id} · ${property.countryCode} · ${property.currency}`);
// wip/147-ai-goals: `getAiConfig` is async now, off the port.
const aiCfg = await getAiConfig(scope);
console.log(`  models: ${aiCfg.categoriseModels.join(", ")}`);
console.log(`  asking…\n`);

const started = Date.now();
let r;
try {
  r = await researchValuation({
    apiKey: key,
    models: aiCfg.categoriseModels,
    property: {
      description: parts,
      address: null,
      currency: property.currency,
      areaSqm: property.areaSqm,
      history: property.valuations.length
        ? `Previously recorded: ${property.valuations.map((v) => `${v.asOf} ${v.value}`).join("; ")}`
        : "No previous valuation has been recorded.",
      profileBrief: profileBrief((await getProfile(scope))),
    },
  });
} catch (e) {
  console.error(`  ✗ the call itself failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
const checked = validateValuation(
  { ...r.proposal, dropped: [...r.rateDropped] }, new Date().toISOString().slice(0, 10),
);

/* THE THREE CLAIMS khipu-private#18 SAID ONLY A REAL CALL COULD SETTLE, each reported
   separately so a partial answer is visible rather than averaged into a pass. */
const ok = (label: string, pass: boolean, detail = "") =>
  console.log(`  ${pass ? "ok  " : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`);

ok("the model answered in the schema, not prose",
  typeof r.proposal === "object" && r.proposal !== null && "confidence" in r.proposal,
  `${r.model} in ${elapsed}s`);
ok("`:online` search fired and a source came back",
  typeof checked.url === "string" && /^https?:\/\//.test(checked.url),
  checked.url ?? "no url in the reply");
ok("the validator survived a real reply",
  Array.isArray(checked.dropped),
  checked.dropped.length ? `dropped: ${checked.dropped.join("; ")}` : "nothing dropped");
ok("and the result is worth offering to the reader",
  valuationWorthOffering(checked),
  `value ${checked.value ?? "—"}, confidence ${checked.confidence}`);

/* THE CLAIM THE PROMPT FIX HAS TO EARN. The first run's figures were all exact
   area multiplications the MODEL performed, and its upper bound came from a rate
   its own basis never mentioned. So the check is not "did it answer" but "did the
   arithmetic move into this codebase" — every figure on screen divided by the
   area must be a rate the model actually reported. */
const area = property.areaSqm;
const reported = [r.proposal.ratePerSqm, r.proposal.ratePerSqmLow, r.proposal.ratePerSqmHigh]
  .filter((x): x is number => typeof x === "number" && Number.isFinite(x));

/* STRICT, AND THE FIRST VERSION WAS NOT. It read `reported.length > 0 ||
   value !== null`, which passes whenever anything at all came back, and it
   guarded the traceability assertion with `if (reported.length)` — skipping the
   check in precisely the case the defect recurs, which is the model returning a
   total and no rate. A check that steps aside when the thing it watches for
   happens is worse than no check. */
if (area) {
  ok("the model reported a per-square-metre rate rather than a total it computed",
    reported.length > 0,
    reported.length ? `rates ${reported.join(", ")}` : "NO RATE — it gave a total instead");

  const figures = [checked.value, checked.low, checked.high]
    .filter((x): x is number => typeof x === "number");
  ok("and every figure traces back to one of those rates",
    figures.length > 0 && figures.every((v) => reported.some((rate) => Math.abs(v / area - rate) < 1)),
    `area ${area} m²; ${[checked.value, checked.low, checked.high]
      .map((v) => (v == null ? "—" : (v / area).toFixed(0))).join(" / ")} per m²`);
} else {
  console.log("  note  no floor area recorded, so there is nothing to multiply and "
    + "nothing to trace — record one and run this again.");
}
if (checked.dropped.length) {
  console.log(`  note  refused: ${checked.dropped.join("; ")}`);
}

console.log(`\n  value    ${checked.value ?? "—"} ${property.currency}`);
console.log(`  range    ${checked.low ?? "—"} – ${checked.high ?? "—"}`);
console.log(`  as of    ${checked.asOf ?? "—"}`);
console.log(`  rates    ${r.proposal.ratePerSqmLow ?? "—"} / ${r.proposal.ratePerSqm ?? "—"} / `
  + `${r.proposal.ratePerSqmHigh ?? "—"} per m²`);
console.log(`  basis    ${checked.basis.slice(0, 300)}`);
console.log(`  cost     $${(r.costUsd ?? 0).toFixed(4)}  `
  + `(${r.promptTokens ?? 0} prompt, ${r.completionTokens ?? 0} completion)`);
console.log(`\n  nothing was saved: this ran against ${COPY}\n`);
