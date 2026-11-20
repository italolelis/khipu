/**
 * Which database to use, and how to reach it, resolved from the environment.
 *
 * Pure and parameterised on purpose: the environment comes in as an argument
 * and the password-file read is injected, so every branch below is reachable
 * from a unit test with no database running and no files on disk. The only
 * thing that opens a connection is `./index.ts`, which calls this once.
 *
 * THERE IS NO PRECEDENCE BETWEEN THE TWO CONNECTION FORMS. `DATABASE_DSN` and
 * the decomposed form (`DATABASE_HOST` and friends) are alternatives, and
 * supplying both is refused rather than resolved. The rejected design is the
 * obvious one — let the DSN win — and it fails in the dark: a leftover
 * `DATABASE_HOST` from a previous deploy sits in the environment being ignored
 * while the operator reads it as the thing they configured. A connection built
 * half from one source and half from the other is worse still, because the
 * host it reaches is not written down anywhere. `KHIPU_KEY` vs `KHIPU_KEYFILE`
 * in `src/lib/crypto.ts` is the same shape and is likewise never merged.
 *
 * THE DSN IS PASSED THROUGH OPAQUELY. Parsing it here would invent a second
 * grammar for connection strings that has to agree with the driver's about
 * `sslmode`, unix sockets, multiple hosts and percent-encoding — and the first
 * disagreement is a connection that this module claims is one thing and the
 * driver makes into another. That is also why "both forms set" is detected by
 * presence and never by comparing what they say.
 *
 * THE PASSWORD IS A `Secret`, NOT A STRING, and the reason is that nobody
 * decides to log a password. They log the config object, or interpolate it
 * into an error, and the value rides along. `Secret` renders as a placeholder
 * through every one of those paths — template strings, `console.log`,
 * `JSON.stringify` — and yields the plaintext only to a `reveal()` call that a
 * reader can grep for. `fingerprint()` in `src/lib/crypto.ts` is the existing
 * convention and is deliberately NOT reused here: it shows the first and last
 * four characters, which is the right trade for an API token displayed beside
 * its own ciphertext and the wrong one for a password an operator has probably
 * used somewhere else.
 */
import { readFileSync } from "node:fs";
import { inspect } from "node:util";

const ADAPTERS = ["sqlite", "postgres"] as const;
export type DatabaseAdapter = (typeof ADAPTERS)[number];

/** The default SQLite path, unchanged since before there was an adapter. */
export const DEFAULT_SQLITE_PATH = "./data/khipu.db";

const DEFAULT_POSTGRES_PORT = 5432;

/** A TCP port is 16 bits, so this is the whole space one can name. */
const MAX_PORT = 65535;

/** What a redacted password renders as, everywhere. */
const REDACTED = "[redacted]";

/* THERE IS NO `NO_QUERY_BUILDER` MARKER HERE ANY MORE, and its absence is khipu-private#149.
   `Scope` carried a `db` that was a throwing Proxy under Postgres, and
   `scripts/test-pg.ts` matched this module's copy of the refusal text to tell a
   file still waiting for its batch from a real disagreement between the
   adapters. Every one of those call sites is on the repository port, so a
   failure on Postgres is now a failure and there is nothing left to classify.
   Do not reintroduce a shared error string for a harness to match on: the
   classification it enabled is the thing that was wrong, not the mechanism. */

/** A value that must not reach a log line, a stack trace or an error message. */
export interface Secret {
  /** The plaintext. Call this where the connection is opened, and nowhere else. */
  reveal(): string;
  toString(): string;
  toJSON(): string;
  [inspect.custom](): string;
}

function secret(value: string): Secret {
  return {
    reveal: () => value,
    toString: () => REDACTED,
    toJSON: () => REDACTED,
    [inspect.custom]: () => REDACTED,
  };
}

/** The decomposed form. Everything an orchestrator injects as separate values. */
export interface PostgresParts {
  kind: "parts";
  host: string;
  port: number;
  database: string;
  user: string;
  password: Secret;
}

/** One connection string, handed to the driver as written. */
export interface PostgresDsn {
  kind: "dsn";
  dsn: string;
}

export type DatabaseConfig =
  | { adapter: "sqlite"; path: string }
  | { adapter: "postgres"; connection: PostgresDsn | PostgresParts };

/**
 * A contradiction or an omission in the environment, raised at startup.
 *
 * Its own class so that the startup path can tell an operator's mistake from a
 * connection failure — and so that a test can assert the distinction without
 * matching on prose.
 */
export class DatabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseConfigError";
  }
}

/**
 * The environment, as this module needs it: named strings, read-only.
 *
 * Not `NodeJS.ProcessEnv`, which Next augments with a REQUIRED `NODE_ENV` —
 * that would make every caller, and every test, hand over a variable this
 * resolver has no interest in.
 */
export type Environment = Readonly<Record<string, string | undefined>>;

/** Reads a secret from a file path. Injected so tests need no filesystem. */
export type SecretFileReader = (path: string) => string;

/* ---------------------------------------------------------------------------
   THE `turbopackIgnore` COMMENT BELOW IS LOAD-BEARING, for the same reason the
   one in `src/lib/crypto.ts` is, and that comment block is the long version.

   Turbopack reads `fs` calls statically to decide which files a route needs
   shipped with it. The path here comes from an environment variable, which is
   a branch it cannot evaluate, so it gives up and traces THE WHOLE PROJECT
   into that route's bundle — reported obliquely, as a warning, as "Encountered
   unexpected file in NFT list" naming a file nothing imports.

   Ignoring is correct and not a silencing: a Docker or Kubernetes secret is
   mounted at runtime by the orchestrator. It is not a build input, it must
   never be bundled, and at build time it does not exist to be traced.
--------------------------------------------------------------------------- */
const readSecretFile: SecretFileReader = (path) =>
  readFileSync(/* turbopackIgnore: true */ path, "utf8");

/**
 * An environment variable that was actually set to something.
 *
 * An empty string counts as unset, because that is how `docker compose` passes
 * a variable it lists but has no value for. Treating `""` as present would
 * make every stack file that names `DATABASE_DSN` without setting it collide
 * with the decomposed form and refuse to start.
 */
function envValue(env: Environment, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * The decomposed variables, in the order an error should list them.
 *
 * Exported for the test that asserts each one collides with a DSN: a seventh
 * variable added here must not be able to arrive with no test behind it.
 */
export const DECOMPOSED = [
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_NAME",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
  "DATABASE_PASSWORD_FILE",
] as const;

/**
 * Resolve the database configuration, or explain why it cannot be resolved.
 *
 * Throws `DatabaseConfigError` on any contradiction. Never includes a secret
 * in what it throws, including the DSN — which carries its password inline.
 */
export function resolveDatabaseConfig(
  env: Environment = process.env,
  read: SecretFileReader = readSecretFile,
): DatabaseConfig {
  const requested = envValue(env, "DATABASE_ADAPTER") ?? "sqlite";
  /* Case-insensitively, and deliberately: `Postgres` is not an ambiguous
     answer to this question, and refusing it would be a refusal that teaches
     nothing. The error below quotes what the operator actually wrote. */
  const adapter = requested.toLowerCase();
  if (!ADAPTERS.includes(adapter as DatabaseAdapter)) {
    throw new DatabaseConfigError(
      `DATABASE_ADAPTER=${requested} is not an adapter this build has. `
      + `Valid values: ${ADAPTERS.join(", ")}.`,
    );
  }

  const dsn = envValue(env, "DATABASE_DSN");
  const decomposed = DECOMPOSED.filter((name) => envValue(env, name) !== undefined);

  // Both forms at once, which is the contradiction this module exists for.
  // The variable NAMES are named and their values are not: `DATABASE_DSN`
  // holds a password and so, sometimes, does `DATABASE_PASSWORD`.
  if (dsn !== undefined && decomposed.length > 0) {
    throw new DatabaseConfigError(
      "DATABASE_DSN and the decomposed form are alternatives, and both are set: "
      + `DATABASE_DSN, and ${decomposed.join(", ")}. `
      + "Unset one — there is deliberately no precedence between them, because a "
      + "connection built half from each reaches a host that is written down nowhere.",
    );
  }

  if (adapter === "sqlite") {
    /* Postgres connection details under the SQLite adapter, which is the
       likeliest mistake of the lot: a DSN pasted in by an operator who never
       set `DATABASE_ADAPTER`. The default cannot become an opt-in — it is what
       keeps every existing checkout and the unit suite working — so the app
       would otherwise run happily on a local file while the operator watched
       an untouched Postgres and looked for the bug in the app. */
    const stray = dsn !== undefined ? ["DATABASE_DSN", ...decomposed] : decomposed;
    if (stray.length > 0) {
      throw new DatabaseConfigError(
        `DATABASE_ADAPTER is sqlite, so ${stray.join(", ")} would be ignored. `
        + "Set DATABASE_ADAPTER=postgres to use them, or unset them.",
      );
    }
    return { adapter: "sqlite", path: envValue(env, "KHIPU_DB") ?? DEFAULT_SQLITE_PATH };
  }

  if (dsn !== undefined) return { adapter: "postgres", connection: { kind: "dsn", dsn } };

  if (decomposed.length === 0) {
    throw new DatabaseConfigError(
      "DATABASE_ADAPTER=postgres but there is nothing to connect to. Set DATABASE_DSN, "
      + "or the decomposed form: DATABASE_HOST, DATABASE_NAME, DATABASE_USERNAME and a "
      + "password (DATABASE_PASSWORD_FILE or DATABASE_PASSWORD).",
    );
  }

  return { adapter: "postgres", connection: parts(env, read) };
}

function parts(env: Environment, read: SecretFileReader): PostgresParts {
  const missing = (["DATABASE_HOST", "DATABASE_NAME", "DATABASE_USERNAME"] as const)
    .filter((name) => envValue(env, name) === undefined);
  if (missing.length > 0) {
    throw new DatabaseConfigError(
      `DATABASE_ADAPTER=postgres is configured by the decomposed form, which is `
      + `incomplete: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} unset.`,
    );
  }

  const raw = envValue(env, "DATABASE_PORT");
  // Parsed rather than passed along, so `5432 ` or a copied `:5432` fails here
  // instead of arriving at the driver as NaN and reading as a network fault.
  const port = raw === undefined ? DEFAULT_POSTGRES_PORT : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw new DatabaseConfigError(`DATABASE_PORT=${raw} is not a port number.`);
  }

  return {
    kind: "parts",
    host: envValue(env, "DATABASE_HOST")!,
    port,
    database: envValue(env, "DATABASE_NAME")!,
    user: envValue(env, "DATABASE_USERNAME")!,
    password: password(env, read),
  };
}

function password(env: Environment, read: SecretFileReader): Secret {
  const file = envValue(env, "DATABASE_PASSWORD_FILE");

  /* The file wins, because that is how Swarm and Kubernetes inject a secret:
     a mounted path, so the value never appears in an environment variable and
     never in `docker inspect`. And a file that cannot be read is a startup
     failure rather than a fall back to `DATABASE_PASSWORD` — an operator who
     set the path has said the variable is not the source of truth any more, so
     silently using it would connect with a credential they believe they
     retired, and an unreadable mount is not a rare case: a Swarm secret
     arrives owned by a uid the container may not be running as. */
  if (file !== undefined) {
    let contents: string;
    try {
      contents = read(file);
    } catch (err) {
      throw new DatabaseConfigError(
        `DATABASE_PASSWORD_FILE=${file} could not be read: ${(err as Error).message}`,
      );
    }
    // `echo secret > file` leaves a newline, and a password cannot end in one.
    const trimmed = contents.replace(/\r?\n$/, "").trim();
    if (trimmed === "") {
      // A mount that has not landed yet is present and empty, which would
      // otherwise become a connection attempt with no password at all.
      throw new DatabaseConfigError(`DATABASE_PASSWORD_FILE=${file} is empty.`);
    }
    return secret(trimmed);
  }

  /* Not trimmed and not required. A password may legitimately carry outer
     whitespace, and a Postgres reached over a private network with `trust` or
     a `.pgpass` needs none at all — an operator who set nothing has said so.

     Which is why a blank FILE is refused above while a blank variable is not,
     and the asymmetry is the point: a file is a mount, and a mount that has
     not landed yet is indistinguishable from one holding whitespace. Nobody
     sets `DATABASE_PASSWORD` to a space by accident; a secret can very easily
     arrive as one. */
  return secret(env.DATABASE_PASSWORD ?? "");
}

/**
 * A one-line description safe to log or put in an error.
 *
 * The DSN is NOT in it. A DSN embeds its own password, so the useful-looking
 * version of this function — print the connection string — is the one that
 * writes a credential into every startup log.
 */
export function describeDatabaseConfig(config: DatabaseConfig): string {
  if (config.adapter === "sqlite") return `sqlite at ${config.path}`;
  const c = config.connection;
  return c.kind === "dsn"
    ? "postgres from DATABASE_DSN"
    : `postgres at ${c.host}:${c.port}/${c.database} as ${c.user}`;
}
