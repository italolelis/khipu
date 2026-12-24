/* ---------------------------------------------------------------------------
   THE READER'S OWN BANK-CONNECTIONS APPLICATION, AS A SERVICE (spec #73, #81;
   ADR-0016, ADR-0010).

   WHAT IT IS. To read a bank through an Aggregator a reader registers their own
   application with the vendor and signs every call with its private key
   (ADR-0016: each user brings their own, so a leak exposes only them and the
   free terms apply). Khipu holds that application as one row per reader
   (`connections`, route `application`, `src/domain/aggregator.ts`). It is not a
   Source and no bank list shows it. These Operations set it up, test it, age it,
   rotate it and remove it. Connecting a bank under it is #82.

   THE PRIVATE KEY NEVER LEAVES. It is made here, on the server, sealed with the
   credential key (`sealApplicationKey`) before it reaches an Operation, and
   opened only to sign (`openEnableBanking`) and to derive the public half
   (`applicationPublicKey`), both in `lib/aggregators/registry.ts`. Nothing in
   this file holds it as a plain string, and the one write Operation that stores
   it takes the ENVELOPE, so neither an audit row, an idempotency record nor a
   result can contain it. What a reader downloads is the public half, derived on
   demand: the store keeps no copy, so there is no second value to drift.

   WHICH ARE WITHHELD FROM TOKENS, AND WHICH ARE NOT (ADR-0010). Making or
   replacing the key is "credential storage": a stolen token able to rotate it
   would lock the owner out of every bank until they uploaded a new public half.
   Those two (`generateBankApplicationKey`, `rotateBankApplicationKey`) are
   `sessionOnly`, and so is REMOVAL (security audit F-2f9b359863): it destroys the same
   key and ends every bank session at the vendor, a lock-out stronger than rotation.
   The application id is not a secret and the key never passes through the caller, so
   setting the id, reading the application and its key's age, downloading the public
   half and Test are in the spec.

   NETWORK CALLS STAY OUT OF TRANSACTIONS, as `connectOpenRouter` and
   `testConnection` do (khipu-private#175): Test and the ending of sessions call
   the vendor, and holding the exclusive SQLite unit across that would stall
   every other writer for as long as the vendor takes. Key generation is CPU, and
   is likewise done first. Each is a plain function that checks the Permission,
   does the slow thing, then records the outcome through a real write Operation
   (`storeBankApplicationKey`, `recordBankApplicationTest`,
   `recordBankApplicationRemoval`) that carries the audit row and `dry_run`.

   REMOVING THE APPLICATION ENDS EVERY SESSION FIRST and keeps what the reader
   has: each bank's Connection stays (now `expired`, its Consent `revoked`), and
   every account and transaction stays. A session that will not end stops the
   removal and names the bank, because once the key is gone nobody can end it
   from here; `force` is the way out when the key itself is what is broken (a
   keyfile that changed), and it says which sessions were left to the vendor's
   console. A dry run ends nothing.

   A FAILED TEST IS AN ANSWER, not a refusal: the test ran, and the vendor's own
   error code is in the sentence (story 7: "whether the key, the id or the
   redirect is wrong"). A Test that cannot start because there is no key or no id
   is a refusal naming the step, and records nothing.
--------------------------------------------------------------------------- */
import {
  AggregatorError, type Aggregator, type ApplicationCheck,
} from "@/lib/aggregators/types";
import {
  aggregatorFor, applicationPublicKey, sealApplicationKey,
} from "@/lib/aggregators/registry";
import { generateApplicationKeyAsync } from "@/lib/aggregators/enablebanking/signing";
import { DEFAULT_KEY_ALGORITHM, DEFAULT_KEY_TYPE, type ApplicationSummary } from "@/domain/aggregator";
import { getProfile as readProfile } from "@/lib/profile";
import { institutionLabel } from "@/lib/sources/registry";
import { SourceUnreachable } from "@/lib/sources/timeout";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused, PermissionDenied, isFirstParty,
  type Ctx, type RunOptions,
} from "./operation";
import { AGGREGATOR_ROUTE } from "@/domain/connections";

/* ------------------------------- the views -------------------------------- */

/** Prompt a rotation once the key is this old (spec #73 story 9). Days, not a calendar year. */
export const KEY_ROTATION_SUGGESTED_AFTER_DAYS = 365;

/** `none` is "no application yet"; the rest are the vocabulary of a bank's Connection. */
export const APPLICATION_STATES = ["none", "configured", "connected", "error"] as const;
export type ApplicationState = (typeof APPLICATION_STATES)[number];

/**
 * The application as a caller sees it. NO KEY, in the type: not the private one, not its
 * envelope, not a fingerprint of either (the fingerprint of a short key would narrow it).
 * Times are unix seconds.
 */
export type BankApplicationView = {
  state: ApplicationState;
  stateDetail: string | null;
  /** A key exists. The id may still be missing. */
  hasKey: boolean;
  appId: string | null;
  keyAlgorithm: string | null;
  keyType: string | null;
  keyCreatedAt: number | null;
  /** Whole days since the key was made. Null with no key. */
  keyAgeDays: number | null;
  /** The key is older than `KEY_ROTATION_SUGGESTED_AFTER_DAYS`: a suggestion, never a requirement. */
  rotationSuggested: boolean;
  lastTestedAt: number | null;
};

const STATE_OF: Record<string, Exclude<ApplicationState, "none">> = {
  configured: "configured", connected: "connected", error: "error",
};

function viewOf(app: ApplicationSummary | undefined, nowMs = Date.now()): BankApplicationView {
  if (!app) {
    return {
      state: "none", stateDetail: null, hasKey: false, appId: null, keyAlgorithm: null, keyType: null,
      keyCreatedAt: null, keyAgeDays: null, rotationSuggested: false, lastTestedAt: null,
    };
  }
  /* A row with no key yet (an id saved first cannot happen, but a cleared one can) has no age. */
  const hasKey = app.keyCreatedAt !== null;
  const age = hasKey ? Math.max(0, Math.floor((nowMs / 1000 - app.keyCreatedAt!) / 86_400)) : null;
  return {
    /* A state this file was not taught reads as `error`, which asks to be looked at; `connected` would lie. */
    state: STATE_OF[app.status] ?? "error",
    stateDetail: app.statusDetail,
    hasKey,
    appId: app.appId,
    keyAlgorithm: app.keyAlgorithm,
    keyType: app.keyType,
    keyCreatedAt: app.keyCreatedAt,
    keyAgeDays: age,
    rotationSuggested: age !== null && age >= KEY_ROTATION_SUGGESTED_AFTER_DAYS,
    lastTestedAt: app.lastTestedAt,
  };
}

/* -------------------------------- the reads -------------------------------- */

/** The application, its state and its key's age. Safe for a page and for a token: no key in it. */
export const getBankApplication = defineOperation({
  name: "getBankApplication",
  permission: "khipu.sources.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<BankApplicationView> =>
    viewOf(await ctx.scope.store.aggregator.applicationSummary()),
});

export type ApplicationPublicKey = {
  /**
   * SPKI PEM. The vendor's form asks for a "public certificate", but a bare public
   * key is accepted too: spike #76 (2026-12-09) registered a sandbox application
   * with one and signed requests to it succeeded. So Khipu needs no X.509 step.
   */
  publicKey: string;
  algorithm: string;
  keyType: string;
  keyCreatedAt: number;
};

/** The public half, to upload to the vendor. It cannot sign, so a token may read it. */
export const getBankApplicationPublicKey = defineOperation({
  name: "getBankApplicationPublicKey",
  permission: "khipu.sources.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<ApplicationPublicKey> => {
    const app = await ctx.scope.store.aggregator.application();
    if (!app?.secret || app.keyCreatedAt === null) {
      throw new OperationNotFound("There is no key yet. Generate one first.");
    }
    try {
      return {
        publicKey: applicationPublicKey(app),
        algorithm: app.keyAlgorithm ?? DEFAULT_KEY_ALGORITHM,
        keyType: app.keyType ?? DEFAULT_KEY_TYPE,
        keyCreatedAt: app.keyCreatedAt,
      };
    } catch (e) {
      if (e instanceof AggregatorError) throw new OperationRefused(e.message);
      throw e;
    }
  },
});

/* --------------------------------- the key --------------------------------- */

type KeyMode = "generate" | "rotate";

const ROTATED_DETAIL =
  "New key made. Upload its public half in the vendor's console, then press Test. Banks cannot be read until you do.";

/**
 * Store a key that has already been generated and sealed. The write half of generate and
 * rotate, `sessionOnly` for the reason in the header. IT TAKES THE ENVELOPE: a caller that
 * held the PEM would be a place for it to be logged.
 *
 * The preconditions are checked HERE, inside the transaction, as well as before the slow
 * keygen: two tabs pressing Generate must not both win, and the second must not silently
 * replace the first's key (the loser's public half would then be the one uploaded).
 */
export const storeBankApplicationKey = defineOperation<
  { sealed: string; algorithm: string; keyType: string; mode: KeyMode },
  BankApplicationView
>({
  name: "storeBankApplicationKey",
  permission: "khipu.sources.write",
  kind: "write",
  sessionOnly: true,
  target: (i) => `bank-application:${i.mode}`,
  run: async (ctx, { sealed, algorithm, keyType, mode }) => {
    const store = ctx.scope.store.aggregator;
    const existing = await store.application();
    if (mode === "generate" && existing?.secret) {
      throw new OperationRefused("There is already a key. Rotate it to make a new one.");
    }
    if (mode === "rotate" && !existing?.secret) {
      throw new OperationRefused("There is no key to rotate. Generate one first.");
    }
    await store.saveApplication({
      secret: sealed, keyAlgorithm: algorithm, keyType, keyCreatedAt: Math.floor(Date.now() / 1000),
      /* A new key is untested whatever the last Test said, and the vendor does not know it yet. */
      status: "configured", statusDetail: mode === "rotate" ? ROTATED_DETAIL : null, lastTestedAt: null,
    });
    return viewOf(await store.applicationSummary());
  },
});

export type GeneratedKey = {
  /** The half to upload. The private half is stored and never returned. */
  publicKey: string;
  application: BankApplicationView;
};

async function makeKey(ctx: Ctx, mode: KeyMode, options: RunOptions): Promise<GeneratedKey> {
  const has = Boolean((await ctx.scope.store.aggregator.applicationSummary())?.keyCreatedAt);
  /* The early refusal: do not spend a second of CPU on a key that will be turned away. */
  if (mode === "generate" && has) throw new OperationRefused("There is already a key. Rotate it to make a new one.");
  if (mode === "rotate" && !has) throw new OperationRefused("There is no key to rotate. Generate one first.");

  const { privateKeyPem, publicKeyPem } = await generateApplicationKeyAsync();
  const application = await storeBankApplicationKey(ctx, {
    sealed: sealApplicationKey(privateKeyPem), algorithm: DEFAULT_KEY_ALGORITHM, keyType: DEFAULT_KEY_TYPE, mode,
  }, { dryRun: options.dryRun });
  return { publicKey: publicKeyPem, application };
}

function sessionOnlyGuard(ctx: Ctx, name: string): void {
  if (!isFirstParty(ctx.actor)) {
    throw new PermissionDenied(`${name} can only be done from a signed-in session.`);
  }
  assertMay(ctx, name, "khipu.sources.write");
}

/**
 * Make the reader's key pair on the server (RSA-3072, RS256: ADR-0016) and store the private
 * half sealed. Answers with the PUBLIC half to upload. SESSION ONLY, and not in the spec.
 * Refused when a key exists: replacing one is `rotateBankApplicationKey`, which says what it costs.
 */
export const generateBankApplicationKey = Object.assign(
  async (ctx: Ctx, _input: void, options: RunOptions = {}): Promise<GeneratedKey> => {
    sessionOnlyGuard(ctx, "generateBankApplicationKey");
    return makeKey(ctx, "generate", options);
  },
  {
    operationName: "generateBankApplicationKey", permission: "khipu.sources.write" as const,
    kind: "write" as const, sessionOnly: true,
  },
);

/**
 * Replace the key with a new pair. The vendor still holds the OLD public half until the reader
 * uploads the new one, so banks cannot be read until then: the result says so and the application
 * goes back to untested. SESSION ONLY.
 * ASSUMPTION(spike #76): sessions already granted keep working once the new public half is
 * uploaded to the same application (the vendor ties sessions to the application, not the key).
 */
export const rotateBankApplicationKey = Object.assign(
  async (ctx: Ctx, _input: void, options: RunOptions = {}): Promise<GeneratedKey> => {
    sessionOnlyGuard(ctx, "rotateBankApplicationKey");
    return makeKey(ctx, "rotate", options);
  },
  {
    operationName: "rotateBankApplicationKey", permission: "khipu.sources.write" as const,
    kind: "write" as const, sessionOnly: true,
  },
);

/* --------------------------------- the id ---------------------------------- */

/** An id is pasted from the vendor's console: a UUID today, but nothing here depends on that. */
const APP_ID_MAX = 128;

/**
 * Save the application id the reader pasted. It needs a key first (the checklist's order), and a
 * new id is untested: it has not been shown to match the key. The id is not a secret.
 */
export const saveBankApplicationId = defineOperation<{ appId: string }, BankApplicationView>({
  name: "saveBankApplicationId",
  permission: "khipu.sources.write",
  kind: "write",
  target: () => "bank-application:id",
  run: async (ctx, input) => {
    const appId = String(input.appId ?? "").trim();
    if (!appId) throw new OperationRefused("The application id is required.");
    if (/\s/.test(appId) || appId.length > APP_ID_MAX) {
      throw new OperationRefused("That does not look like an application id: it is one word, copied from the vendor's console.");
    }
    const store = ctx.scope.store.aggregator;
    const app = await store.applicationSummary();
    if (!app?.keyCreatedAt) throw new OperationRefused("Generate the key first, then paste the id the vendor gives you.");
    await store.saveApplication({ appId, status: "configured", statusDetail: null, lastTestedAt: null });
    return viewOf(await store.applicationSummary());
  },
});

/* --------------------------------- testing --------------------------------- */

export type BankApplicationTest = {
  ok: boolean;
  /** What the vendor said, with its own error code when it refused. Prose. */
  detail: string;
  /** False for a sandbox application: it works but cannot read real banks. Null when the vendor was not reached. */
  production: boolean | null;
  /** The name the reader gave the application in the vendor's console. */
  applicationName: string | null;
  /** Banks the vendor lists for `country`, or null when no country was known or the check failed first. */
  bankCount: number | null;
  country: string | null;
  application: BankApplicationView;
};

/** Record what a Test said. The write half of `testBankApplication`; see the header for the split. */
export const recordBankApplicationTest = defineOperation<{ ok: boolean; detail: string }, BankApplicationView>({
  name: "recordBankApplicationTest",
  permission: "khipu.sources.write",
  kind: "write",
  target: () => "bank-application:test",
  run: async (ctx, { ok, detail }) => {
    const store = ctx.scope.store.aggregator;
    await store.saveApplication({
      status: ok ? "connected" : "error", statusDetail: detail, lastTestedAt: Math.floor(Date.now() / 1000),
    });
    return viewOf(await store.applicationSummary());
  },
});

const withCode = (e: AggregatorError): string =>
  e.code && !e.message.includes(e.code) ? `${e.message} (${e.code})` : e.message;

type Verdict = Pick<BankApplicationTest, "ok" | "detail" | "production" | "applicationName" | "bankCount" | "country">;

function judge(
  check: ApplicationCheck, redirectUrl: string | undefined, bank: { country: string; count: number } | null,
): Verdict {
  const base = { production: check.production, applicationName: check.name, bankCount: bank?.count ?? null, country: bank?.country ?? null };
  if (!check.active) {
    return { ...base, ok: false, detail: `The application "${check.name}" is not active at the vendor. Activate it in the vendor's console.` };
  }
  if (redirectUrl && !check.redirectUrls.includes(redirectUrl)) {
    const listed = check.redirectUrls.length ? check.redirectUrls.join(", ") : "none";
    return {
      ...base, ok: false,
      detail: `The redirect URL ${redirectUrl} is not whitelisted on the application "${check.name}" (it lists: ${listed}). Add it in the vendor's console.`,
    };
  }
  const sentences = [`The application "${check.name}" is active.`];
  if (!check.production) {
    sentences.push("It is a sandbox application: it works, but it cannot read real banks. Create a restricted-production one.");
  }
  sentences.push(bank
    ? `${bank.count} bank${bank.count === 1 ? "" : "s"} listed for ${bank.country}.`
    : "Choose a country to also list its banks.");
  return { ...base, ok: true, detail: sentences.join(" ") };
}

/**
 * Sign a token, ask the vendor about the application and, when a country is known, list its banks.
 * The answer is recorded on the application (`connected` or `error`, and when). A refusal by the
 * vendor is a verdict naming its error code, not an exception. The country defaults to the
 * reader's residence; with neither, banks are not listed and the verdict says so, because a
 * default country would be an assumption about the reader.
 *
 * `redirectUrl`, when given, is compared with the URLs the application whitelists, so a typo is
 * found here and not halfway through a consent (story 8). `dry_run` still asks the vendor and
 * records nothing. NO NETWORK CALL IS INSIDE A TRANSACTION. The key is not forwarded as an
 * idempotency key: a test is repeatable, and a replayed verdict would answer "does it work now"
 * with yesterday's.
 */
export async function testBankApplication(
  ctx: Ctx, input: { country?: string; redirectUrl?: string }, options: RunOptions = {},
): Promise<BankApplicationTest> {
  assertMay(ctx, "testBankApplication", "khipu.sources.write");
  const stored = await ctx.scope.store.aggregator.application();
  if (!stored?.secret) throw new OperationRefused("Generate a key first.");
  if (!stored.appId) throw new OperationRefused("Paste the application id first.");

  let country = input.country?.trim().toUpperCase() || null;
  if (country !== null && !/^[A-Z]{2}$/.test(country)) throw new OperationRefused("country must be a two-letter country code.");
  country ??= (await readProfile(ctx.scope)).residence;

  let verdict: Verdict;
  try {
    const aggregator: Aggregator = aggregatorFor(stored);
    const check = await aggregator.checkApplication();
    /* Banks only for an application that passed: listing needs the same token, and a
       refused one would only repeat the refusal under a second heading. */
    const banks = check.active && country ? await aggregator.banks(country) : null;
    verdict = judge(check, input.redirectUrl, banks && country ? { country, count: banks.length } : null);
  } catch (e) {
    if (e instanceof AggregatorError) {
      verdict = { ok: false, detail: withCode(e), production: null, applicationName: null, bankCount: null, country };
    } else if (e instanceof SourceUnreachable) {
      verdict = { ok: false, detail: e.message, production: null, applicationName: null, bankCount: null, country };
    } else {
      throw e;
    }
  }

  const application = await recordBankApplicationTest(
    ctx, { ok: verdict.ok, detail: verdict.detail }, { dryRun: options.dryRun, report: options.report },
  );
  return { ...verdict, application };
}

/* -------------------------------- removing --------------------------------- */

export type BankApplicationRemoval = {
  /** Sessions ended at the vendor. On a dry run, how many a real call would end. */
  endedSessions: number;
  /** Sessions that would not end (only with `force`; without it they refuse the removal). */
  failed: Array<{ sourceId: string; message: string }>;
  /** Bank Connections left in place, now `expired`. Their rows are untouched. */
  connectionsKept: number;
  /** What to tell the reader next: the vendor's console still holds the application. */
  message: string;
};

/** Mark the ended Consents and their Connections, then remove the application. The write half. */
export const recordBankApplicationRemoval = defineOperation<{ sourceIds: string[] }, { connectionsKept: number }>({
  name: "recordBankApplicationRemoval",
  permission: "khipu.sources.write",
  kind: "write",
  target: () => "bank-application",
  run: async (ctx, { sourceIds }) => {
    const store = ctx.scope.store.aggregator;
    if (!(await store.applicationSummary())) throw new OperationNotFound("There is no application to remove.");
    for (const sourceId of sourceIds) {
      await store.setConsentStatus(sourceId, "revoked");
      await ctx.scope.store.connections.patch(sourceId, {
        status: "expired",
        statusDetail: "The bank connections application was removed, so this bank's permission ended. Connect it again to resume.",
      }, AGGREGATOR_ROUTE);
    }
    await store.removeApplication();
    return { connectionsKept: (await ctx.scope.store.connections.listAll()).length };
  },
});

const REMOVED_MESSAGE =
  "Application removed and every bank session ended. Delete the application in the vendor's console too. Your accounts and transactions are untouched.";

/**
 * Remove the application, ending every active session first (see the header). `force` goes ahead
 * past a session that will not end, which is for a key that no longer opens; it names the banks
 * whose sessions are then the vendor's console's to close. A retry after a refusal is safe: ending
 * is silent for a session that is already over.
 */
export const removeBankApplication = Object.assign(
  async (ctx: Ctx, input: { force?: boolean }, options: RunOptions = {}): Promise<BankApplicationRemoval> => {
  sessionOnlyGuard(ctx, "removeBankApplication");
  const store = ctx.scope.store.aggregator;
  const app = await store.application();
  if (!app) throw new OperationNotFound("There is no application to remove.");

  /* An expired or revoked Consent's session is already over; only a live one is asked about. */
  const live = (await store.consents()).filter((c) => c.status === "active");
  /* A BANK'S NAME ON SCREEN, NEVER ITS SOURCE KEY (#83 decision 2): `enablebanking:DE:…` is storage. The
     Connection's label is the vendor's own spelling, stored on connect; the minted key read back as words is
     the fallback for a row that predates it. */
  const names = new Map((await ctx.scope.store.connections.listAll())
    .filter((c) => c.route === AGGREGATOR_ROUTE).map((c) => [c.sourceId, c.label ?? institutionLabel(c.sourceId)]));
  const failed: BankApplicationRemoval["failed"] = [];
  const ended: string[] = [];

  if (options.dryRun) {
    ended.push(...live.map((c) => c.sourceId));
  } else if (live.length) {
    let aggregator: Aggregator | null = null;
    let unusable: string | null = null;
    try { aggregator = aggregatorFor(app); } catch (e) {
      if (!(e instanceof AggregatorError)) throw e;
      unusable = withCode(e);
    }
    for (const c of live) {
      if (!aggregator) { failed.push({ sourceId: c.sourceId, message: unusable ?? "No way to reach the vendor." }); continue; }
      try {
        await aggregator.endConsent(c.sessionId);
        ended.push(c.sourceId);
      } catch (e) {
        if (e instanceof AggregatorError) failed.push({ sourceId: c.sourceId, message: withCode(e) });
        else if (e instanceof SourceUnreachable) failed.push({ sourceId: c.sourceId, message: e.message });
        else throw e;
      }
    }
    if (failed.length && !input.force) {
      throw new OperationRefused(
        `The application was not removed because ${failed.length === 1 ? "a session" : "some sessions"} could not be ended: `
        + failed.map((f) => `${names.get(f.sourceId) ?? institutionLabel(f.sourceId)} (${f.message})`).join("; ")
        + ". Try again, or remove it anyway if the key no longer works.",
      );
    }
  }

  /* On a forced removal the sessions that would not end are still over for Khipu: it can no longer sign. */
  const sourceIds = options.dryRun ? ended : live.map((c) => c.sourceId);
  const { connectionsKept } = await recordBankApplicationRemoval(ctx, { sourceIds }, { dryRun: options.dryRun });
  return {
    endedSessions: ended.length,
    failed,
    connectionsKept,
    message: failed.length
      ? `Application removed. ${failed.length} session${failed.length === 1 ? "" : "s"} could not be ended (${failed.map((f) => names.get(f.sourceId) ?? institutionLabel(f.sourceId)).join(", ")}): delete the application in the vendor's console to close them.`
      : REMOVED_MESSAGE,
  };
},
  {
    operationName: "removeBankApplication", permission: "khipu.sources.write" as const,
    kind: "write" as const, sessionOnly: true,
  },
);
