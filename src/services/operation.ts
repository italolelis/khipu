/* ---------------------------------------------------------------------------
   THE ONE WRAPPER EVERY OPERATION IS DECLARED THROUGH. ADR-0009, ADR-0010.

   A Service is a module per feature (`src/services/<feature>.ts`); an Operation
   is one function in it, and this is the only way to make one. What is done
   here, once, is what no adapter — a server action today, an API dispatcher
   next — is then able to forget:

     1. check the Actor's Permission (and `sessionOnly`);
     2. refuse an Idempotency-Key until something honours it (see below);
     3. open the transaction, for a write;
     4. run it — and for `dryRun`, ROLL IT BACK AFTER A REAL RUN;
     5. append the audit row, inside that same transaction.

   A DRY RUN IS THE REAL WRITE, ROLLED BACK, AND NOT A SECOND CODE PATH. The
   delete preview used to be its own function computing what delete would take;
   the two agree only until somebody changes one. Here the preview cannot
   disagree with the commit because it IS the commit, undone. The audit row goes
   in the same transaction, so it vanishes with the rest and a preview leaves no
   trace. A nested `transact` is a savepoint (khipu-private#179, src/lib/scope.ts), so a write
   Operation called from inside another transaction rolls back its own part on a
   throw or a dry run, and only that part. An Operation composing another
   should still pass its own `ctx` and no `dryRun`: the outer unit owns the
   preview, and a second, inner one would be a second code path for it.
   Nothing networked belongs inside either: on SQLite the outermost transaction
   is exclusive (khipu-private#175) and every other request waits for it.

   A REFUSAL IS AN EXCEPTION, NOT A RETURNED `{ ok: false }`. Throwing is what
   rolls the transaction back and keeps the audit log honest — a refused write
   leaves no row — and it keeps `ok` out of the domain: the adapter turns an
   `OperationRefused` into whatever its transport says (the action returns
   `{ ok:false, message }`, the API will return Problem JSON). Anything that is
   not an `OperationRefused` is a bug and propagates.

   THE ACTOR IS A UNION THAT IS MEANT TO GROW. `SESSION` and `SYSTEM` came first;
   `PAT` and `AUTH0_TOKEN` (ADR-0010) and `APP_SESSION` (ADR-0045) each slotted in by
   adding a member and one `case` in `permissionsOf`, which ends in a `never` check so the compiler lists the
   place that must learn about it. At runtime a kind nobody taught this file
   about holds NO Permission — failing open on an Actor this file has never
   heard of is the one failure here that nobody would see.

   `sessionOnly` ADMITS `SESSION` AND `SYSTEM`, and no token. ADR-0010 withholds
   those Operations from tokens so a stolen one cannot mint more or lock the
   owner out; `SYSTEM` is the app's own scripts and jobs, not a credential
   anybody holds. An App Session is admitted to the few in `APP_SESSION_OPERATIONS`
   and refused the rest (ADR-0045).

   IDEMPOTENCY LIVES HERE, NOT IN THE HTTP LAYER (khipu-private#241), so every adapter that
   passes a key gets it. For a write with a key, inside the write's transaction:

     - a stored (user, Operation, key) with the SAME input fingerprint replays
       the stored output: nothing runs, nothing is audited;
     - the same key with a DIFFERENT fingerprint is `IdempotencyKeyReused`
       (HTTP 422 `idempotency-key-reused`): the client is reusing a key for a
       different request, and answering with the first request's result would be
       a confident lie. 422 and not 409, following the IETF Idempotency-Key
       draft; 409 is kept for the race below;
     - a first run stores its output with the fingerprint (SHA-256 of the
       canonical JSON of the input: keys sorted, so property order is not a
       difference) after the audit row, in the same transaction;
     - two requests racing on one key: the unique index lets one commit, and the
       other gets `IdempotencyInFlight` (HTTP 409) after rolling back its own
       write. The client retries and receives the replay.

   WHAT IS NOT STORED: a refusal (it rolled back, so the retry runs again and
   refuses again for the same reason, or succeeds if the cause was fixed) and a
   dry run (it neither reads nor writes a key; a preview must not be refused by,
   or consume, a key meant for the real call).

   RETENTION IS 24 HOURS (`IDEMPOTENCY_TTL_SECONDS`), the same as a job's stored
   result (ADR-0009). An expired row is ignored and replaced on lookup, and every
   keyed write deletes the user's expired rows in its own transaction, so there
   is no cleanup job to forget; see `schema.ts` § idempotencyKeys.

   A key on a READ is an error: there is nothing to replay and a client sending
   one is confused about what it is calling.
--------------------------------------------------------------------------- */
import { JobBusy } from "@/lib/jobs";
import { createHash } from "node:crypto";
import { transact, type Scope } from "@/lib/scope";

/* ------------------------------- permissions ------------------------------ */

/** The resource families of ADR-0010 § Permissions. Each has a `.read` and a `.write`. */
export const PERMISSION_RESOURCES = [
  "transactions", "categories", "rules", "accounts", "portfolio", "property",
  /* `goals` WAS HERE and was retired with Goals (#173): a stored token that still
     names `khipu.goals.*` stays valid, and the retired Permission grants nothing. */
  "equity", "subscriptions", "budgets", "imports", "sources", "jobs",
  /* `ai` WAS HERE and was retired when Khipu stopped calling a model (#180): a
     stored token that still names `khipu.ai.*` stays valid, and the retired
     Permission grants nothing. */
  "profile",
  /* `tax` WAS HERE and was retired with the Tax pack (#177), as `goals` was:
     a stored token that still names `khipu.tax.*` stays valid and grants nothing. */
  /* #152: Wrapped. Its own family, because the year's story is a summary of
     everything else, and a token that may read one feature is not thereby one that
     may read the year. */
  "wrapped",
] as const;

export type PermissionResource = (typeof PERMISSION_RESOURCES)[number];

/**
 * `khipu.<resource>.<access>`, or `khipu.read` for every read. In code and docs
 * this is a Permission and never a "scope": `Scope` is the tenancy boundary.
 */
export type Permission = `khipu.${PermissionResource}.${"read" | "write"}` | "khipu.read";

/* --------------------------------- actors --------------------------------- */

/** The reader in the browser: every Permission the user has, which is all of them. */
export type SessionActor = { kind: "SESSION" };
/** The app itself — a sync, a script, a background job. */
export type SystemActor = { kind: "SYSTEM" };

/**
 * Who an Operation was performed by. NOT the user: the user is whose data it
 * is (`ctx.scope`), the Actor is the instrument. `PAT` and `AUTH0_TOKEN` are
 * added here by the tickets that introduce them; see the header.
 */
export type PatActor = { kind: "PAT"; id: string; permissions: readonly Permission[] };
/**
 * An Auth0 access token (ADR-0010 § 2). `clientId` is the token's `azp`: which
 * APPLICATION acted, which is what a per-user audit log can usefully say. It is
 * deliberately not the `sub`, which would only restate the user whose log it is
 * and put an identity-provider subject into a table that is shown and exported.
 */
export type Auth0TokenActor = {
  kind: "AUTH0_TOKEN"; clientId: string | null; permissions: readonly Permission[];
  /** The token's `exp`, Unix seconds. Optional only so a test can forge an Actor without one. */
  expiresAt?: number;
};
/**
 * A native app's App Session (ADR-0045): the reader, on one device, so it holds every
 * Permission. `id` is which device. IT IS NOT A SESSION, except for the Operations in
 * `APP_SESSION_OPERATIONS`: a phone is lost more often than a laptop.
 */
export type AppSessionActor = {
  kind: "APP_SESSION"; id: string;
  /** When the access token it called with runs out, Unix seconds. */
  expiresAt?: number;
};
export type Actor = SessionActor | SystemActor | PatActor | Auth0TokenActor | AppSessionActor;

/** What a context carries into every Operation. */
export type Ctx = { scope: Scope; actor: Actor };

/**
 * The `sessionOnly` Operations an App Session may also call (ADR-0045 § What it may do).
 * The reader types a bank's credentials into the app and no model sees them, which was
 * the reason to withhold these. ADDING ONE IS A REVIEWED CHANGE: a phone is lost more
 * often than a laptop. `operation-parity.test.ts` holds each one's reason, and refuses
 * a name here that has none or is not `sessionOnly`.
 */
export const APP_SESSION_OPERATIONS: ReadonlySet<string> = new Set([
  "connectSource", "saveConnection", "startBankConsent", "completeBankConsent",
]);

/**
 * The owner at the keyboard (SESSION) or Khipu's own code (SYSTEM): the two Actors no
 * token stands behind. NOT EXPORTED: a guard written on it alone would refuse an App
 * Session what the list above allows, so a guard goes through `countsAsSession`, or
 * through `isWebOrSystem` where ADR-0045 keeps the act off the app too.
 */
const isFirstParty = (actor: Actor): boolean => actor.kind === "SESSION" || actor.kind === "SYSTEM";

/**
 * Whether this Actor may do what only a signed-in session may (ADR-0010's `sessionOnly`,
 * a credential stored, a cancellation link set), asked about one named Operation.
 *
 * ONE PREDICATE, because the comparison was once written out at nine call sites, and a
 * change in one copy would change who may do what at some of them and not the others.
 */
export function countsAsSession(actor: Actor, operation: string): boolean {
  return isFirstParty(actor) || (actor.kind === "APP_SESSION" && APP_SESSION_OPERATIONS.has(operation));
}

/**
 * Whether this is the reader in the web app, or Khipu's own code: for what ADR-0045 keeps
 * web-only, where an App Session is refused as a token is. It takes no name, so nothing
 * added to `APP_SESSION_OPERATIONS` can open what it guards.
 */
export const isWebOrSystem = (actor: Actor): boolean => isFirstParty(actor);

/** The `sessionOnly` check. Also called directly by an Operation that must refuse before it calls out. */
export function assertSession(actor: Actor, operation: string): void {
  if (countsAsSession(actor, operation)) return;
  const where = APP_SESSION_OPERATIONS.has(operation) ? "a signed-in session or the Khipu app" : "a signed-in session";
  throw new PermissionDenied(`${operation} can only be done from ${where}.`);
}

export const sessionContext = (scope: Scope): Ctx => ({ scope, actor: { kind: "SESSION" } });
export const systemContext = (scope: Scope): Ctx => ({ scope, actor: { kind: "SYSTEM" } });

/** What the actor holds: everything, or an explicit list. */
function permissionsOf(actor: Actor): "ALL" | readonly Permission[] {
  switch (actor.kind) {
    case "SESSION":
    case "SYSTEM":
    case "APP_SESSION":
      return "ALL";
    case "PAT":
    case "AUTH0_TOKEN":
      return actor.permissions;
    default: {
      /* Compile time: a new member of `Actor` lands here and fails to build until
         it has a case. Run time: a value the type says cannot exist holds nothing. */
      const unknown: never = actor;
      void unknown;
      return [];
    }
  }
}

/** Whether a token's list covers `needed`. `khipu.read` covers every `.read`. */
export function covers(held: readonly Permission[], needed: Permission): boolean {
  return held.includes(needed) || (needed.endsWith(".read") && held.includes("khipu.read"));
}

/* -------------------------------- the errors ------------------------------ */

/** The Actor may not do this. The adapter turns it into 403 or a message. */
export class PermissionDenied extends Error {
  /** The Permission the Actor lacked, when the refusal is about one (khipu-private#270): clients read this, not `message`. */
  constructor(message: string, readonly permission?: Permission) { super(message); }
}

/** The Operation declined, with a reason a reader can act on. Rolls the write back. */
export class OperationRefused extends Error {}

/** The key was used before for a different input. The adapter maps it to 422. */
export class IdempotencyKeyReused extends Error {}

/** Another request holding the same key is committing; retry shortly. The adapter maps it to 409. */
export class IdempotencyInFlight extends Error {}

/**
 * The thing the Operation was asked about is not there, or is not the caller's.
 * A refusal in every way that matters (it rolls back, it is not audited), and the
 * one the API answers 404 rather than 422: an id that is somebody else's must be
 * indistinguishable from one that never existed.
 */
export class OperationNotFound extends OperationRefused {}

/** What a screen says when something broke that the reader cannot act on. */
export const UNEXPECTED_MESSAGE = "Something went wrong. Nothing was changed.";

/**
 * THE SENTENCE A SERVER ACTION MAY HAND BACK AS A VALUE. A refusal (and its
 * not-found kind) and a run already in flight carry prose a Service wrote for the
 * reader, so they pass unchanged. Anything else is a driver, vendor or programming
 * error whose text names tables, constraints or URLs: it is logged here, where only
 * the operator reads it, and the reader gets a fixed sentence. Next redacts an
 * error that is THROWN in production but not one returned as `{ ok: false, message }`,
 * which is how three action files sent `e.message` to the browser (F-637e9bfd0b).
 */
export function readerMessage(e: unknown, fallback: string = UNEXPECTED_MESSAGE): string {
  if (e instanceof OperationRefused || e instanceof JobBusy) return e.message;
  console.error("[action] unexpected error withheld from the client:", e);
  return fallback;
}

/** Thrown inside the transaction to unwind a dry run; never escapes the wrapper. */
class DryRunUnwind extends Error {
  constructor(readonly result: unknown) { super("dry run"); }
}

/* ------------------------------ the declaration --------------------------- */

/** How long a key and its response are kept, in seconds. 24 hours; see the header. */
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/** What the wrapper tells its caller about a run, filled in by `run`. */
export type RunReport = {
  replayed?: boolean;
  /** A job Operation's out-parameter: settles when the work it started has finished, however it ended. */
  settled?: Promise<void>;
};

export type RunOptions = {
  /** Do the real write, return its real result, and roll it all back. Writes only. */
  dryRun?: boolean;
  /** Make the write safe to retry; see the header. Writes only. */
  idempotencyKey?: string;
  /** Out-parameter: set `replayed` when the result came from a stored key. */
  report?: RunReport;
};

/** Canonical JSON: object keys sorted, `undefined` dropped, so equal inputs print equal. */
function canonical(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  /* A BINARY INPUT (a Statement's bytes, khipu-private#249) IS FINGERPRINTED BY ITS DIGEST. Left
     to the generic branch below, `Object.entries` of a ten-megabyte Buffer is ten
     million keys. The digest keeps "the same key with a different file" a reused
     key, which is the property the fingerprint exists for. */
  if (value instanceof Uint8Array) return `"bytes:sha256:${createHash("sha256").update(value).digest("hex")}"`;
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

const fingerprintOf = (input: unknown): string =>
  createHash("sha256").update(canonical(input)).digest("hex");

export type OperationSpec<I, O> = {
  /** The Operation's name everywhere: in code, in the audit log, and in the API contract. */
  name: string;
  permission: Permission;
  /** Must agree with the Permission's access word; checked at declaration. */
  kind: "read" | "write";
  sessionOnly?: boolean;
  /** What the audit row names as the target, from what the run returned. */
  target?: (input: I, output: O) => string | null;
  /**
   * Whether this run changed anything. Defaults to yes. An edit that turned out
   * to be empty is a write that did not happen, and the log must not say it did.
   */
  changed?: (output: O) => boolean;
  /**
   * The part of the input that says WHAT WAS ASKED, for the Idempotency-Key
   * comparison. Defaults to all of it. Leave out what rides along with a request
   * and differs on an honest retry, such as the caller's address.
   */
  fingerprint?: (input: I) => unknown;
  run: (ctx: Ctx, input: I) => Promise<O>;
};

export type Operation<I, O> = ((ctx: Ctx, input: I, options?: RunOptions) => Promise<O>) & {
  readonly operationName: string;
  readonly permission: Permission;
  readonly kind: "read" | "write";
  readonly sessionOnly: boolean;
};

/**
 * The Actor check, on its own, for a Service function that must refuse BEFORE it
 * does work the wrapper cannot hold. `stageImport` and `commitStagedImport`
 * (src/services/imports.ts) parse and preview a Statement outside any
 * transaction — the preview is its own rolled-back transaction, and nested inside
 * the wrapper's it would be only a savepoint, so the outer commit would still
 * hold the stage and the deleted expired bytes it was meant to keep apart (khipu-private#179)
 * — so they check the Permission first with this, and then hand the write to a real
 * Operation. The wrapper checks again; this one is the early refusal.
 */
export function assertMay(ctx: Ctx, name: string, permission: Permission): void {
  const held = permissionsOf(ctx.actor);
  if (held !== "ALL" && !covers(held, permission)) {
    throw new PermissionDenied(`${name} needs ${permission}.`, permission);
  }
}

export function defineOperation<I, O>(spec: OperationSpec<I, O>): Operation<I, O> {
  const access = spec.permission === "khipu.read" ? "read" : spec.permission.split(".")[2];
  if (access !== spec.kind) {
    throw new Error(
      `${spec.name} is a ${spec.kind} but declares ${spec.permission}, a ${access} Permission. `
      + "A write guarded by a read Permission is a write any read-only token can make.",
    );
  }

  const call = async (ctx: Ctx, input: I, options: RunOptions = {}): Promise<O> => {
    /* 1. THE ACTOR. Before anything else, so a refused caller costs nothing. */
    if (spec.sessionOnly) assertSession(ctx.actor, spec.name);
    const held = permissionsOf(ctx.actor);
    if (held !== "ALL" && !covers(held, spec.permission)) {
      throw new PermissionDenied(`${spec.name} needs ${spec.permission}.`, spec.permission);
    }

    if (spec.kind === "read") {
      if (options.dryRun) throw new Error(`${spec.name} is a read; there is nothing to dry run.`);
      if (options.idempotencyKey !== undefined) {
        throw new Error(`${spec.name} is a read; an Idempotency-Key means nothing on one.`);
      }
      return spec.run(ctx, input);
    }

    /* 2-5. TRANSACTION, KEY LOOKUP, RUN, AUDIT, KEY STORE. All one fate: the
       audit row and the stored key commit with the write or not at all. */
    const key = options.dryRun ? undefined : options.idempotencyKey;
    try {
      return await transact(ctx.scope, async (tx) => {
        const nowSeconds = Math.floor(Date.now() / 1000);
        const fingerprint = key === undefined ? "" : fingerprintOf(spec.fingerprint ? spec.fingerprint(input) : input);

        if (key !== undefined) {
          const stored = await tx.store.idempotency.find(spec.name, key);
          if (stored && stored.createdAt <= nowSeconds - IDEMPOTENCY_TTL_SECONDS) {
            await tx.store.idempotency.remove(spec.name, key);
          } else if (stored) {
            if (stored.fingerprint !== fingerprint) {
              throw new IdempotencyKeyReused(
                `The Idempotency-Key ${JSON.stringify(key)} was already used for a different request to ${spec.name}. `
                + "Send a new key for a new request.",
              );
            }
            if (options.report) options.report.replayed = true;
            return JSON.parse(stored.response) as O;
          }
        }

        const out = await spec.run({ scope: tx, actor: ctx.actor }, input);
        if (options.dryRun) throw new DryRunUnwind(out);
        if (!spec.changed || spec.changed(out)) {
          await tx.store.audit.record({
            actor: ctx.actor.kind,
            /* WHICH token or device, so revoking one comes with a list of what it did. */
            actorId: ctx.actor.kind === "PAT" || ctx.actor.kind === "APP_SESSION" ? ctx.actor.id
              : ctx.actor.kind === "AUTH0_TOKEN" ? ctx.actor.clientId : null,
            operation: spec.name,
            target: spec.target?.(input, out) ?? null,
            recordedAt: nowSeconds,
          });
        }
        if (key !== undefined) {
          const first = await tx.store.idempotency.record({
            operation: spec.name, key, fingerprint, response: JSON.stringify(out ?? null), createdAt: nowSeconds,
          });
          if (!first) {
            throw new IdempotencyInFlight(
              `Another request with the Idempotency-Key ${JSON.stringify(key)} is being processed. Retry in a moment.`,
            );
          }
          await tx.store.idempotency.deleteCreatedBefore(nowSeconds - IDEMPOTENCY_TTL_SECONDS);
        }
        return out;
      });
    } catch (e) {
      if (e instanceof DryRunUnwind) return e.result as O;
      throw e;
    }
  };

  return Object.assign(call, {
    operationName: spec.name, permission: spec.permission, kind: spec.kind,
    sessionOnly: spec.sessionOnly ?? false,
  });
}
