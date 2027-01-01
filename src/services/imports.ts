/* ---------------------------------------------------------------------------
   IMPORTS, AS A SERVICE: A STATEMENT IS UPLOADED ONCE. khipu-private#249, ADR-0009.

   THE FLOW IS STAGE, LOOK, COMMIT, and the middle step is the point. `stageImport`
   receives the file, picks the adapter, parses it, previews it — the real import,
   run and rolled back (`planImport`) — and stores the BYTES and the preview under
   the user's scope. `commitStagedImport` parses the STORED bytes with the STORED
   adapter and applies them. The screen used to upload the file twice, once to
   preview and once to commit, so the commit parsed whatever the browser sent the
   second time; a bank that changes an export between the two, or a client that
   picks a different file, made "what you saw" and "what was applied" different
   things. Now there is one upload and the commit cannot see any other bytes.

   NOTHING IS WRITTEN TO DISK. A Statement is somebody's whole financial history;
   a temp file is a place it can outlive its expiry. It is a blob in the row
   (`src/db/schema.ts` § stagedImports) and it is deleted with the row.

   ONE HOUR, AND NO CRON. `expiresAt` is stored; every stage, read and commit of
   a user deletes that user's expired rows first, and an expired row is "not
   found" even before it is deleted. A commit refused as expired therefore finds
   its bytes gone as well, which is the acceptance criterion and not a side
   effect.

   WHY `stageImport` AND `commitStagedImport` ARE NOT `defineOperation` DIRECTLY.
   An Operation's write runs inside the wrapper's transaction, and `planImport`'s
   preview is a transaction of its own that it unwinds. Nested inside the
   wrapper's, `transact` is only a savepoint (khipu-private#179): the preview unwinds its own
   part, but the parse and the deletion of expired bytes would sit inside the
   wrapper's transaction, holding SQLite's exclusive unit (khipu-private#175) for the length
   of a parse and undone by a refusal's rollback. So each is a function with the same
   call shape — (ctx, input, options?) — that checks the Permission, does the
   work that must stay outside a transaction (parse and preview; deleting expired
   bytes, which a refusal's rollback would otherwise undo), and then performs the
   write through a real Operation (`recordStagedImport`, `applyStagedImport`)
   that carries the audit row, `dry_run` and `Idempotency-Key`. A caller never
   sees the split.

   THE ACTION AND THE HANDLER BOTH CALL THESE and neither knows the adapters,
   the limit or the clock.
--------------------------------------------------------------------------- */
import { listCategories, upsertCategoryByName } from "@/lib/categories";
import { slugOf as slug } from "@/lib/category-tree";
import { financeSchema } from "@/lib/schema";
import { importReading, type ImportReading } from "@/lib/imports";
import { invalidate } from "@/lib/cache";
import { recordHealthScore } from "@/lib/health-score-read";
import { ingest, planImport, type ImportPlan } from "@/lib/sources/importer";
import { ADAPTERS, detectAdapter, getAdapter } from "@/lib/sources/registry";
import { isFileAdapter, type FileSourceAdapter, type StatementFormat } from "@/lib/sources/types";
import { bunqCryptoAdapter, parseBunqCryptoTrades } from "@/lib/sources/adapters/bunq-crypto";
import { importCryptoTrades } from "@/lib/sources/crypto/import";
import { encodeWarnings, gradeWarnings } from "@/lib/sources/warnings";
import { describeLimit, MAX_STATEMENT_BYTES } from "@/lib/sources/upload-limit";
import type { Scope } from "@/lib/scope";
import { MAX_STAGED_IMPORTS } from "@/lib/input-bounds";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused,
  type Ctx, type RunOptions,
} from "./operation";

/** How long a Staged Import lives, in seconds. One hour; GLOSSARY.md § Staged Import. */
export const STAGED_IMPORT_TTL_SECONDS = 60 * 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/* --------------------------------- types ---------------------------------- */

export type FileSourceChoice = {
  id: string; name: string; kind: string; setupHint: string;
  formats: readonly StatementFormat[];
  template?: { href: string; fileName: string; label: string };
};

export type ImportPageData = { reading: ImportReading; sources: FileSourceChoice[] };

/** A Statement that has been received and previewed, and not yet applied. */
export type StagedImport = {
  id: string;
  fileName: string;
  source: { id: string; name: string };
  createdAt: number;
  expiresAt: number;
  preview: ImportPlan;
};

export type CommittedImport = {
  /** The id the Statement was staged under; it no longer exists. */
  id: string;
  source: { id: string; name: string };
  inserted: number;
  /** Rows already present (for the crypto export: attached to a recorded payment, or added by an earlier import). */
  existing: number;
  warnings: string[];
  message: string;
};

/* ---------------------------------- reads --------------------------------- */

/** What the Import screen shows: the history, and the file sources on offer. */
export const getImportPage = defineOperation({
  name: "getImportPage",
  permission: "khipu.imports.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<ImportPageData> => ({
    reading: await importReading(ctx.scope),
    // Plain data crosses to the view: an adapter carries functions, which cannot.
    sources: ADAPTERS.filter(isFileAdapter).map((a) => ({
      id: a.id, name: a.name, kind: a.kind, setupHint: a.setupHint ?? "", template: a.template,
      formats: a.formats,
    })),
  }),
});

/** A Source whose Statements can be uploaded, as an app's import screen needs it (#196). */
export type StatementInstitution = {
  id: string; name: string; country: string | null; formats: readonly StatementFormat[];
};

/** The adapter registry read back: what can be uploaded, before anything fails. */
export const listStatementInstitutions = defineOperation({
  name: "listStatementInstitutions",
  permission: "khipu.imports.read",
  kind: "read",
  run: async (_ctx: Ctx, _input: void): Promise<StatementInstitution[]> =>
    ADAPTERS.filter(isFileAdapter).map((a) => ({
      id: a.id, name: a.name, country: a.country, formats: a.formats,
    })),
});

/** Delete this user's expired Staged Imports. Outside any transaction on purpose; see the header. */
async function pruneExpired(scope: Scope): Promise<void> {
  await scope.store.stagedImports.deleteExpired(nowSeconds());
}

function toStaged(row: {
  id: string; fileName: string; sourceId: string; preview: string; createdAt: number; expiresAt: number;
}): StagedImport {
  return {
    id: row.id, fileName: row.fileName,
    source: { id: row.sourceId, name: getAdapter(row.sourceId)?.name ?? row.sourceId },
    createdAt: row.createdAt, expiresAt: row.expiresAt,
    preview: JSON.parse(row.preview) as ImportPlan,
  };
}

const GONE = "There is no such staged import, or it has expired. Upload the Statement again.";

/** A Staged Import by id: the preview it was given. Expired or foreign is "not found". */
export const getStagedImport = defineOperation({
  name: "getStagedImport",
  permission: "khipu.imports.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: string }): Promise<StagedImport> => {
    await pruneExpired(ctx.scope);
    const row = await ctx.scope.store.stagedImports.find(input.id);
    // `expiresAt` is checked as well as the prune: the clock can pass between the two statements.
    if (!row || row.expiresAt <= nowSeconds()) throw new OperationNotFound(GONE);
    return toStaged(row);
  },
});

/* ------------------------------- reading a file --------------------------- */

type Parsed = {
  adapter: FileSourceAdapter;
  result: Awaited<ReturnType<FileSourceAdapter["parse"]>>;
};

const asBuffer = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

/**
 * Resolve the bytes to an adapter and parse them. The refusals are the sentences
 * the screen has always shown.
 */
async function parseStatement(bytes: Uint8Array, fileName: string, sourceId: string | undefined): Promise<Parsed> {
  if (bytes.byteLength === 0) throw new OperationRefused("No file selected.");
  if (bytes.byteLength > MAX_STATEMENT_BYTES) {
    throw new OperationRefused(
      `File is ${(bytes.byteLength / 1e6).toFixed(1)} MB — the limit is ${describeLimit()}.`,
    );
  }
  const buf = asBuffer(bytes);
  const forced = (sourceId ?? "").trim();
  const adapter = forced ? getAdapter(forced) : detectAdapter(fileName, buf.subarray(0, 4000).toString("utf8"));

  if (!adapter) {
    const known = ADAPTERS.filter(isFileAdapter).map((a) => a.name).join(", ");
    throw new OperationRefused(
      /* "ABOVE", AND IT SAID "BELOW". The picker used to sit under the drop zone as
         a fallback for failed detection; it is the first control on the surface
         now, because naming your bank is also how a beginner asks for its export
         instructions. This message renders below the drop zone, so the direction
         inverted with the layout. */
      `Could not tell which institution "${fileName}" is from. Pick it from the list ` +
      `above. File importers available: ${known || "none yet"}.`,
    );
  }
  if (!isFileAdapter(adapter)) throw new OperationRefused(`${adapter.name} is an API source, not a file import.`);

  try {
    const result = await adapter.parse(buf, fileName);
    /* THE CRYPTO EXPORT LEGITIMATELY CONTRIBUTES NEITHER. Its rows mostly add
       detail to transactions that already exist, so its adapter returns nothing
       for the generic importer to write — deliberately, because writing them
       would be the double count. "Found no transactions" would be exactly the
       wrong thing to tell the reader about a file that parsed perfectly. */
    if (adapter.id !== bunqCryptoAdapter.id && !result.transactions.length && !result.holdings.length) {
      throw new OperationRefused(
        `${adapter.name} read the file but found no transactions. ` +
        (result.warnings[0] ?? "The layout may have changed."),
      );
    }
    return { adapter, result };
  } catch (e) {
    if (e instanceof OperationRefused) throw e;
    throw new OperationRefused(`${adapter.name} failed to parse: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/* -------------------------------- staging --------------------------------- */

export type StageInput = {
  fileName: string;
  /** The Statement exactly as received. */
  bytes: Uint8Array;
  /** Name the adapter instead of detecting it. */
  sourceId?: string;
};

type Recorded = StageInput & { adapterId: string; preview: ImportPlan };

/**
 * Persist the staged row: the write half of `stageImport`, named for what the
 * audit log says, since the wrapper records `name`.
 */
const recordStagedImport = defineOperation({
  name: "stageImport",
  permission: "khipu.imports.write",
  kind: "write",
  target: (_in: Recorded, out: StagedImport) => `import:${out.id}`,
  run: async (ctx: Ctx, input: Recorded): Promise<StagedImport> => {
    const at = nowSeconds();
    await ctx.scope.store.stagedImports.deleteExpired(at);
    const row = await ctx.scope.store.stagedImports.create({
      fileName: input.fileName, sourceId: input.adapterId, bytes: input.bytes,
      preview: JSON.stringify(input.preview), createdAt: at, expiresAt: at + STAGED_IMPORT_TTL_SECONDS,
    });
    return toStaged(row);
  },
});

/**
 * Receive a Statement: parse it, preview it, and keep its bytes for the commit.
 * With `dryRun` everything happens and nothing is kept.
 *
 * `ctx.scope` MUST NOT BE INSIDE A TRANSACTION. The preview is its own rolled-back
 * transaction; see the header.
 */
export async function stageImport(ctx: Ctx, input: StageInput, options: RunOptions = {}): Promise<StagedImport> {
  assertMay(ctx, "stageImport", "khipu.imports.write");
  /* A CAP ON WHAT ONE READER CAN PARK. Each Staged Import holds its whole file (up to
     10 MB) in the database for an hour, and nothing counted them: a loop of uploads
     filled storage for every user, and rows were pruned only when the same user
     staged again. Counted BEFORE the parse, so a refused upload costs no preview.
     Concurrent uploads can overshoot by the number in flight; the bound is a
     ceiling on parked bytes, not a quota to the file. */
  if (await ctx.scope.store.stagedImports.countLive(nowSeconds()) >= MAX_STAGED_IMPORTS) {
    throw new OperationRefused(
      `You already have ${MAX_STAGED_IMPORTS} files waiting to be imported. Commit or discard some, ` +
      `or wait up to an hour for them to expire, then try again.`,
    );
  }
  const { adapter, result } = await parseStatement(input.bytes, input.fileName, input.sourceId);
  let preview: ImportPlan;
  try {
    preview = adapter.id === bunqCryptoAdapter.id
      ? await cryptoPlan(ctx.scope, input.bytes, true)
      : await planImport(ctx.scope, adapter.id, result, { fileName: input.fileName, route: "statement" });
  } catch (e) {
    throw new OperationRefused(e instanceof Error ? e.message : String(e));
  }
  return recordStagedImport(ctx, { ...input, adapterId: adapter.id, preview }, options);
}

/* -------------------------------- committing ------------------------------ */

const applyStagedImport = defineOperation({
  name: "commitStagedImport",
  permission: "khipu.imports.write",
  kind: "write",
  target: (i: { id: string }) => `import:${i.id}`,
  run: async (ctx: Ctx, input: { id: string }): Promise<CommittedImport> => {
    const row = await ctx.scope.store.stagedImports.find(input.id);
    if (!row || row.expiresAt <= nowSeconds()) throw new OperationNotFound(GONE);
    const bytes = await ctx.scope.store.stagedImports.readBytes(input.id);
    if (!bytes) throw new OperationNotFound(GONE);

    /* THE STORED ADAPTER AND THE STORED BYTES, never a fresh detection. */
    const adapter = getAdapter(row.sourceId);
    if (!adapter || !isFileAdapter(adapter)) {
      throw new OperationRefused(`${row.sourceId} is not a file importer any more.`);
    }
    const source = { id: adapter.id, name: adapter.name };

    let out: CommittedImport;
    if (adapter.id === bunqCryptoAdapter.id) {
      const plan = await cryptoPlan(ctx.scope, bytes, false);
      /* THE RUN IS RECORDED HERE, because this branch never reaches `ingest` and
         `ingest` is what writes the `imports` row. Without it a reader whose only
         import was the bunq crypto export read "Statements imported: 0" after
         importing one, and its warnings were lost. IN THE COMMIT AND NOT IN
         `cryptoPlan`, which the preview also calls: a preview must write nothing. */
      await recordCryptoImport(ctx.scope, row.fileName, plan);
      const r = plan.crypto!;
      out = {
        id: row.id, source, inserted: r.created, existing: r.enriched + r.existing,
        warnings: plan.summary.warnings, message: cryptoMessage(r),
      };
    } else {
      const parsed = await adapter.parse!(asBuffer(bytes), row.fileName);
      const sum = await ingest(ctx.scope, adapter.id, parsed, { fileName: row.fileName, route: "statement" });
      out = {
        id: row.id, source, inserted: sum.inserted, existing: sum.existing, warnings: sum.warnings,
        message: `${adapter.name}: ${sum.inserted} new, ${sum.existing} already present`
          + (sum.coveredRows ? `, ${sum.coveredRows} on days the bank connection already covers.` : "."),
      };
    }
    /* THE BYTES GO WITH THE APPLY, IN ITS TRANSACTION: an import that landed leaves
       no Statement behind, and one that rolled back keeps it to be committed again. */
    await ctx.scope.store.stagedImports.remove(row.id);
    return out;
  },
});

/**
 * Apply exactly the bytes that were previewed, then delete them. A second commit
 * of the same id is "not found"; uploading an overlapping Statement again adds
 * nothing, because the import is idempotent on `(account_id, external_id)`.
 */
export async function commitStagedImport(
  ctx: Ctx, input: { id: string }, options: RunOptions = {},
): Promise<CommittedImport> {
  assertMay(ctx, "commitStagedImport", "khipu.imports.write");
  /* PRUNED BEFORE THE WRITE, OUTSIDE ITS TRANSACTION. A commit of an expired
     Staged Import is refused, and a refusal rolls back whatever the wrapper's
     transaction did — so deleting the expired bytes inside it would be undone
     with the refusal. Here the delete stands. */
  await pruneExpired(ctx.scope);
  try {
    const out = await applyStagedImport(ctx, input, options);
    if (!options.dryRun) {
      await recordHealthScore(ctx.scope, "sync");
    }
    return out;
  } finally {
    // The write ran real statements before a dry run unwound them, and anything
    // memoised meanwhile saw them.
    invalidate();
  }
}

/* ---------------------------- the crypto export --------------------------- */

/* The crypto export does not go through `ingest`, and the reason is structural
   rather than a preference. Accounts there are namespaced by source — a
   transaction's key is `${sourceId}-${externalId}` — so an adapter can only ever
   write to its own accounts. The debit that bought the coin belongs to the bunq
   API adapter, and the entire point of this import is to add three columns to
   that row rather than write a second one beside it. There is no version of that
   which fits the generic path, so it has its own, and `importCryptoTrades` uses
   the same run-it-and-roll-it-back trick for the preview. */

async function cryptoPlan(scope: Scope, bytes: Uint8Array, dryRun: boolean): Promise<ImportPlan> {
  const { trades, warnings } = parseBunqCryptoTrades(asBuffer(bytes));
  const report = await importCryptoTrades(scope, trades, { dryRun });
  return {
    summary: {
      inserted: report.created, existing: report.enriched + report.existing,
      internal: report.internal, uncategorised: report.uncategorised, coveredRows: 0, accounts: 0,
      warnings: [...warnings, ...report.refused.map((f) => `Row ${f.row}: ${f.reason}`)],
      unknown: [],
    },
    accounts: [],
    covered: [],
    // At cost, and unpriced — the position the file leaves behind.
    holdings: report.coins.map((c) => ({ name: c.coin, after: c.quantity, status: "new" as const })),
    crypto: report,
  };
}

/**
 * Put the crypto Statement in the history, since its own path skips `ingest`.
 *
 * THE SAME COLUMNS `ingest` WRITES, so the row reads like every other run in the
 * table. "Already present" is a row that attached itself to a payment Khipu had
 * already recorded, or one an earlier import added. NO PERIOD, because the coin
 * ledger's dates are the trades' and this branch does not summarise them.
 */
async function recordCryptoImport(scope: Scope, fileName: string, plan: ImportPlan): Promise<void> {
  const r = plan.crypto!;
  await scope.store.imports.record({
    source: bunqCryptoAdapter.id, fileName,
    rowsInserted: r.created, rowsSkipped: r.enriched + r.existing,
    note: `${r.read} read, ${r.enriched} attached to a payment already recorded`,
    warnings: encodeWarnings(gradeWarnings(plan.summary.warnings)),
  });
}

/** Read, enriched, created, already present, refused — and never a silence. */
function cryptoMessage(r: NonNullable<ImportPlan["crypto"]>): string {
  const parts = [
    `${r.read} ${r.read === 1 ? "row" : "rows"} read`,
    `${r.enriched} attached to a payment already recorded`,
    `${r.created} added`,
    `${r.existing} already present`,
  ];
  if (r.refused.length) parts.push(`${r.refused.length} refused`);
  return `bunq crypto: ${parts.join(", ")}.`;
}

/* ---------------------- the dashboard-file carry-over ---------------------- */

/* THE DASHBOARD-FILE CARRY-OVER, AS A SERVICE. khipu-private#258, ADR-0009.

   `npm run seed` reads the aggregate JSON that predates the database and
   upserts it: meta, accounts and their balances, the category order, periods
   and their lines, one-offs, budgets, holdings and pensions (a file's goals
   are ignored since Goals left core, #173). It was a
   script writing through `scope.store` directly; it is an Operation now so a
   script is no different from any other driving adapter — it names an Actor
   (SYSTEM) and leaves an audit row.

   IDEMPOTENT, as before: every write is an upsert on a natural key or a
   create-or-find, so running it twice is a no-op rather than a duplication.

   ONE UNIT OF WORK NOW, WHERE THE SCRIPT HAD TWO. The script resolved the
   Categories before opening its transaction and wrote holdings and pensions
   after it, and its comment calls that split a recorded gap rather
   than a design. The wrapper's transaction covers all of it: a seed that fails
   half way leaves nothing behind, which is strictly the property a seed wants.
   Nothing here relies on a Category surviving a failed seed.

   WHAT THE FILE IS CHECKED AGAINST is `financeSchema`, here, so an adapter hands
   over whatever it parsed from disk and a malformed file is a refusal that
   names the first issues, not a stack trace.

   NOT HERE: creating the FIRST user. A database with no user has nobody to be an
   Actor for or to own an audit row, so that bootstrap stays in `scripts/_scope.ts`.
   (`npm run seed`, khipu-private#258.) */

export type SeedResult = { counts: Record<string, number> };

export const seedFromDashboardFile = defineOperation<{ raw: unknown; fileName: string }, SeedResult>({
  name: "seedFromDashboardFile",
  permission: "khipu.imports.write",
  kind: "write",
  target: (i) => `file:${i.fileName}`,
  run: async (ctx: Ctx, input) => {
    const parsed = financeSchema.safeParse(input.raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 15)
        .map((i) => `  ${i.path.join(".") || "(root)"} — ${i.message}`).join("\n");
      throw new OperationRefused(`The source file fails schema validation:\n\n${issues}`);
    }
    const d = parsed.data;
    const { scope } = ctx;
    const counts: Record<string, number> = {};
    const bump = (k: string, n = 1) => (counts[k] = (counts[k] ?? 0) + n);

    /* CREATE-OR-FIND for each Category the periods use, never a bucket rewrite:
       the seed has no business restating what a month counted as. */
    const categoryIds = new Map<string, { id: string; created: boolean }>();
    const wanted = new Map<string, string>();
    for (const p of d.periods) for (const l of p.lines) wanted.set(l.category, l.bucket);
    for (const [name, bucket] of wanted) {
      categoryIds.set(name, await upsertCategoryByName(scope, name, bucket));
    }

    // `owner` lives on the identity (users.name); `ensure` writes only a supplied field.
    if (d.meta.owner) await scope.store.users.ensure({ name: d.meta.owner });
    await scope.store.meta.save({
      currency: d.meta.currency,
      updatedAt: d.meta.updatedAt,
    });

    /* Institutions that now have a live connection own their own accounts.
       Seeding one from the profile creates a SECOND row for the same real
       account under a different id — the profile keys on IBAN, the adapter on
       the bank's account number — and net worth then counts that money twice.
       Found in testing: six sub-accounts of one bank appeared twice. The
       duplicates held no transactions, which is why nobody noticed. */
    const live = new Set(
      (await scope.store.connections.list())
        .filter((c) => c.status === "connected")
        .map((c) => c.sourceId.toLowerCase()),
    );
    const isLive = (institution?: string) =>
      !!institution && live.has(institution.toLowerCase().replace(/[^a-z0-9]/g, ""));

    for (const a of d.accounts) {
      if (isLive(a.institution)) {
        bump("accounts skipped (live source owns them)");
        continue;
      }
      /* Conflict on (userId, sourceKey), NOT on the global id: `a.id` comes
         straight out of the seed file and is stable across users, so targeting
         the primary key would let the second person to seed rewrite the FIRST
         person's account. `accounts.upsertBySourceKey` carries the argument. */
      const account = await scope.store.accounts.upsertBySourceKey(a.id, {
        name: a.name, institution: a.institution,
        kind: a.kind, currency: a.currency, interestRate: a.interestRate, note: a.note,
      });
      bump("accounts");

      if (a.asOf) {
        const date = a.asOf.length === 7 ? `${a.asOf}-01` : a.asOf;
        await scope.store.balances.record({ accountId: account.id, date, balance: a.balance });
        bump("balances");
      }
    }

    /* Canonical category order, from whatever the periods use. Only a Category
       created by this run is re-ordered: one that already existed is found,
       not updated. */
    let order = 0;
    for (const name of categoryIds.keys()) {
      const made = categoryIds.get(name)!;
      if (made.created) await scope.store.categories.update(made.id, { sortOrder: order });
      order++;
      bump("categories");
    }

    for (const p of d.periods) {
      await scope.store.periods.upsert({
        key: p.id, label: p.label, shortLabel: p.shortLabel, coverage: p.coverage,
        coverageNote: p.coverageNote, note: p.note, netIncome: p.netIncome,
        source: "manual", isDerived: p.derived,
      }, p.lines.map((l) => ({ category: l.category, bucket: l.bucket, amount: l.amount, note: l.note })));
      bump("periods");
      bump("lines", p.lines.length);
    }

    /* WHOLE LIST, REPLACED: `oneOffs.replace` argues why this is delete-all-then-
       insert — the legacy export has no id of its own to match a stored row on.

       THE FILE NAMES A MONTH BY ITS KEY AND THE COLUMN REFERENCES `periods.id`.
       A month with no period is refused: dropping the link instead would show the
       one-off under EVERY month. */
    const periodIds = new Map((await scope.store.periods.list()).map((p) => [p.key, p.id]));
    await scope.store.oneOffs.replace(d.oneOffs.map((o) => {
      const periodId = o.periodId === undefined ? undefined : periodIds.get(o.periodId);
      if (o.periodId !== undefined && !periodId) {
        throw new OperationRefused(`The one-off "${o.label}" names ${o.periodId}, which has no period.`);
      }
      return { periodId, label: o.label, amount: o.amount, date: o.date, note: o.note };
    }));
    bump("oneOffs", d.oneOffs.length);

    /* Budgets key on the Category, keyed on the slug AND the parent: a slug
       stopped identifying a row when a name became unique among SIBLINGS. A seed
       only writes top-level Categories, so that is what this resolves against. A
       budget for a Category the file never mentions is dropped, with a count. */
    const catBySlug = new Map(
      (await listCategories(scope)).filter((c) => c.parentId === null).map((c) => [c.slug, c.id]),
    );
    for (const b of d.budgets) {
      const categoryId = catBySlug.get(slug(b.category));
      if (!categoryId) { bump("budgets skipped (no such category)"); continue; }
      await scope.store.budgets.set(categoryId, b.monthly);
      bump("budgets");
    }

    /* HOLDINGS ARE WIPED, NOT MERGED: this seed's contract is an UNCONDITIONAL
       replace of the scope's holdings, so a position removed from the JSON since
       the last run disappears. `replace` is the per-source importer's write and
       would leave it; `replaceAll` is the second method for exactly this. */
    await scope.store.holdings.replaceAll(d.holdings.map((h) => ({
      accountId: null, name: h.name, isin: h.isin, value: h.value, shares: h.shares,
      costBasis: h.costBasis, assetClass: h.assetClass, geography: h.geography,
    })));
    bump("holdings", d.holdings.length);

    /* Property and loans are NOT seeded from the legacy file: it held a single
       `debt` figure and a stored `principal`, and inventing a contract date, a
       cost breakdown and a lender per row from a snapshot would fabricate a
       purchase. They are entered, or proposed from transactions. */
    for (const p of d.pensions) { await scope.store.pensions.upsert(p); bump("pensions"); }

    /* THE IMPORT RECORD, LAST, ONCE EVERY COUNT IS FINAL. */
    await scope.store.imports.record({
      source: "seed", fileName: input.fileName,
      rowsInserted: Object.values(counts).reduce((a, b) => a + b, 0),
      note: "Aggregate carry-over from the pre-database JSON file.",
    });
    return { counts };
  },
});
