/* ---------------------------------------------------------------------------
   The identifiers a migration file declares, and which of them Postgres will
   not keep.

   POSTGRES TRUNCATES A LONG IDENTIFIER RATHER THAN REFUSING IT. Over the
   limit it emits a `NOTICE`, shortens the name and carries on, so the object
   is created and the apply exits 0 — the name in the database is simply not
   the name in the migration. That divergence is invisible to everything this
   repo already runs: `schema:parity` compares the two DRIZZLE DECLARATIONS
   rather than what a server made of them, `migrations:check` applies the
   SQLITE chain, and `migrations:generated` only says the committed SQL is what
   the schemas generate — it is generated, truncated name and all. The notice
   was visible to exactly one thing, whoever was watching `psql` scroll past.

   WHAT IT ACTUALLY COSTS, since "the constraint still works" is true and is
   the reason this sat unnoticed. Two failures, both verified against a real
   server in khipu-private#163:

     - A name COLLISION is a hard error. Two identifiers that agree in their
       first 63 bytes and differ after are one name once truncated, so the
       second `ALTER TABLE` fails with `relation … already exists`. That
       arrives at deploy time, in a migration job, against the database that
       by then holds the financial history.
     - Compared AS TEXT the two names are not equal. `where conname = '<64
       bytes>'` does match, which is the trap — `conname` is of type `name`
       and Postgres truncates the literal to fit it, so the comparison
       silently asks a different question than it appears to. Cast either side
       to `text` and it matches nothing. Any tool that reads a name out into a
       string and compares it against the migration's own text disagrees.

   SO THE RULE IS CHECKED ON THE SQL, not on the Drizzle schema objects. The
   SQL is what Postgres reads, and an identifier can reach it by a path a walk
   over the schema does not cover: `scripts/migrations-generate.ts` appends the
   `transaction_allocations` view from `src/db/allocations.ts`, which is a
   string of SQL and not a table object at all.

   IT REFUSES WHAT IT CANNOT LEX, AND THAT IS THE LOAD-BEARING DECISION HERE.
   The first version of this file scanned for `'…'` without handling SQL's own
   `''` escape or dollar quoting, and said in its own comment that an
   unhandled construct would surface as "an assertion failing loudly". It
   would not have. A single unpaired quote makes the scanner treat the whole
   REST OF THE FILE as one string literal, and the answer to "which
   identifiers are too long" then comes back empty — which is spelled the same
   way as "this file is clean". So:

       CREATE VIEW v AS SELECT $$ don't $$;
       CREATE TABLE "<a 64-byte name>" (…)

   passed. The apostrophe inside the dollar-quoted body opened a string that
   never closed, the 64-byte name after it was never looked at, and nothing
   said so. A scanner that can silently see nothing is worse than no scanner,
   because the green tick is what stops anyone looking. This was the third
   hand-rolled scanner in this repo to fail that way.

   The fix is not a SQL parser. It is that every construct is either lexed
   properly or REFUSED BY NAME, and running off the end of a string, a quoted
   identifier or a block comment is an error rather than an end of input.
   `candidateIdentifiers` can now return the wrong answer only by throwing.
   What is refused is listed on `lex` below; extend it there when something
   here first needs to emit one, and the refusal is what will tell you.
--------------------------------------------------------------------------- */

/**
 * The longest identifier Postgres stores without shortening it, in BYTES.
 *
 * `NAMEDATALEN - 1`. `NAMEDATALEN` is 64 and the storage it sizes holds a
 * trailing NUL, so 63 bytes of name fit. IT IS A POSTGRES COMPILE-TIME
 * CONSTANT AND NOT A HOUSE STYLE RULE — not a budget to tidy down to a round
 * 60, and not 64, which is the off-by-one the limit is famous for. Changing it
 * needs a Postgres built with a different `NAMEDATALEN`, which nothing here
 * has.
 *
 * BYTES RATHER THAN CHARACTERS, which is the same number until an identifier
 * is not ASCII and then is not. Postgres truncates on a character boundary but
 * measures the limit in bytes.
 */
export const POSTGRES_IDENTIFIER_LIMIT = 63;

/** An identifier the server would shorten, and the length that did it. */
export type OverLongIdentifier = { identifier: string; bytes: number };

/** The line a refusal points at, so the message names somewhere to look. */
function lineOf(sql: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < sql.length; i++) if (sql[i] === "\n") line++;
  return line;
}

/**
 * Stop, naming the construct rather than guessing at it.
 *
 * THE MESSAGE HAS TO SAY IT IS A REFUSAL AND NOT A FINDING, or the next reader
 * spends their time looking for an over-long identifier that is not there.
 */
function refuse(sql: string, index: number, what: string): never {
  throw new Error(
    `cannot lex the SQL at line ${lineOf(sql, index)}: ${what}.\n`
    + "This is a REFUSAL, not a finding — `src/db/sql-identifiers.ts` did not "
    + "understand the text well enough to say whether any identifier is too long, "
    + "and stopping is the only honest answer. Nothing here has ever generated "
    + "this construct; if something now does, teach `lex` to read it. Do not "
    + "loosen the refusal without doing so: the failure it replaced was this "
    + "scanner silently reporting a file clean because it had lost its place in it.",
  );
}

/** Past a `/* … *\/` comment, counting depth because Postgres nests them. */
function endOfBlockComment(sql: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < sql.length) {
    if (sql.startsWith("/*", i)) { depth++; i += 2; }
    else if (sql.startsWith("*/", i)) { depth--; i += 2; if (depth === 0) return i; }
    else i++;
  }
  refuse(sql, start, "an unterminated block comment");
}

/** Past a `'…'` literal, where `''` is a quote and not the end of it. */
function endOfString(sql: string, start: number): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === "'") {
      if (sql[i + 1] === "'") { i += 2; continue; }
      return i + 1;
    }
    i++;
  }
  refuse(sql, start, "an unterminated string literal");
}

/** A `"…"` identifier and where it ends, with `""` read as one `"`. */
function quotedIdentifier(sql: string, start: number): { name: string; next: number } {
  let name = "";
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === '"') {
      if (sql[i + 1] === '"') { name += '"'; i += 2; continue; }
      return { name, next: i + 1 };
    }
    name += sql[i];
    i++;
  }
  refuse(sql, start, "an unterminated quoted identifier");
}

/** The blanked text and the identifiers, from one pass that cannot desync. */
type Lexed = { blanked: string; identifiers: string[] };

/**
 * One pass over the SQL, producing both answers below.
 *
 * WHAT IT READS: `--` line comments, `/* … *\/` block comments including
 * nested ones, `'…'` literals including the `''` escape, `"…"` identifiers
 * including the `""` escape and including newlines inside them, and bare
 * words.
 *
 * WHAT IT REFUSES, each because reading it wrong is silent rather than loud:
 *
 *   - Dollar quoting, `$$…$$` or `$tag$…$tag$`. The body is arbitrary text,
 *     so an apostrophe in it desynchronises a scanner that does not know the
 *     construct — which is the bug this file was rewritten for. No `$`
 *     appears anywhere in either baseline, so every `$` is refused rather
 *     than only those opening a quote: telling `a$b` the identifier from
 *     `$b$` the tag needs the whole lexer, and refusing a character nothing
 *     emits costs nothing.
 *   - `E'…'` escape strings, where a backslash escapes the closing quote and
 *     desynchronises the same way.
 *   - `U&'…'` and `U&"…"`, whose `\` escapes have the same problem.
 *   - Running off the end of a string, a quoted identifier or a block
 *     comment. End of input is NOT an end of construct; it is the shape the
 *     silent pass had.
 *
 * A QUOTED IDENTIFIER STAYS IN THE BLANKED TEXT, unlike a string literal.
 * `assertApplicable` in `scripts/migrations-generate.ts` scans that text for
 * `schema_migrations`, and drizzle-kit quotes every name it emits — so
 * dropping quoted identifiers would have quietly retired the check that
 * catches a migration trying to create the applier's own table.
 */
function lex(sql: string): Lexed {
  const blanked: string[] = [];
  const identifiers: string[] = [];
  let i = 0;

  while (i < sql.length) {
    const c = sql[i]!;

    if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      i = endOfBlockComment(sql, i);
      continue;
    }
    if (c === "$") {
      refuse(sql, i, "a `$`, which may open a dollar-quoted string");
    }
    /* Before the bare-word branch below, or these would be read as the
       one-letter identifiers `E` and `U` followed by an ordinary literal. */
    if ((c === "E" || c === "e") && sql[i + 1] === "'") {
      refuse(sql, i, "an `E'…'` escape string");
    }
    if ((c === "U" || c === "u") && sql[i + 1] === "&"
      && (sql[i + 2] === "'" || sql[i + 2] === '"')) {
      refuse(sql, i, "a `U&` unicode escape");
    }
    if (c === "'") {
      i = endOfString(sql, i);
      continue;
    }
    if (c === '"') {
      const { name, next } = quotedIdentifier(sql, i);
      identifiers.push(name);
      blanked.push(name);
      i = next;
      continue;
    }
    if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c.charCodeAt(0) > 127) {
      let j = i + 1;
      while (j < sql.length) {
        const d = sql[j]!;
        const word = (d >= "a" && d <= "z") || (d >= "A" && d <= "Z")
          || (d >= "0" && d <= "9") || d === "_" || d.charCodeAt(0) > 127;
        if (!word) break;
        j++;
      }
      const token = sql.slice(i, j);
      identifiers.push(token);
      blanked.push(token);
      i = j;
      continue;
    }

    blanked.push(c);
    i++;
  }

  return { blanked: blanked.join(""), identifiers };
}

/**
 * The SQL with its comments and string literals taken out.
 *
 * WHY THE ASSERTIONS IN `scripts/migrations-generate.ts` ARE UNUSABLE WITHOUT
 * IT, and the migration files are the reason rather than SQL in general: each
 * one opens with a block comment explaining at length why it carries no
 * `BEGIN`, so a check reading the raw text finds the word in the sentence
 * describing its absence and the way to make it pass is to stop writing the
 * sentence. That is the check training the file to be less legible. The same
 * goes for an identifier named in prose — a comment mentioning a long
 * constraint is not a declaration of one.
 *
 * String literals go too, so that a default of `'committed'` on some future
 * status column is not a transaction statement, and a long enough literal is
 * not an identifier.
 */
export function withoutCommentsOrStrings(sql: string): string {
  return lex(sql).blanked;
}

/**
 * Double-quoted identifiers and bare words, every one of them.
 *
 * DELIBERATELY GENEROUS, AND SQL KEYWORDS COME BACK TOO. Being loose is what
 * makes this catch an identifier a precise parser would have to be taught
 * about: drizzle-kit quotes everything it emits, but the
 * `transaction_allocations` view arrives from `src/db/allocations.ts` with its
 * name UNQUOTED, so a quoted-only scan would not see the one statement in the
 * file that no schema walk covers either. Keywords cost nothing to the only
 * question asked of this list — no SQL keyword is anywhere near 63 bytes — so
 * the alternative, a keyword list to subtract, would be a second thing to keep
 * current in exchange for nothing.
 *
 * A CALLER SHOULD CHECK THIS IS NOT EMPTY before concluding anything from
 * `overLongIdentifiers`. Refusals make a lost lexer loud rather than silent,
 * but a file that is entirely one comment still yields nothing from both, and
 * only the caller knows whether the file it handed over should have contained
 * something. `assertApplicable` and the unit suite both assert it.
 */
export function candidateIdentifiers(sql: string): string[] {
  return lex(sql).identifiers;
}

/**
 * The identifiers in this SQL that Postgres would shorten, deduplicated.
 *
 * Empty is the passing answer, with the caveat on `candidateIdentifiers`
 * above: empty means clean only for a file that declares anything at all.
 */
export function overLongIdentifiers(
  sql: string,
  limit = POSTGRES_IDENTIFIER_LIMIT,
): OverLongIdentifier[] {
  const encoder = new TextEncoder();
  const seen = new Map<string, number>();
  for (const identifier of candidateIdentifiers(sql)) {
    const bytes = encoder.encode(identifier).length;
    if (bytes > limit) seen.set(identifier, bytes);
  }
  return [...seen].map(([identifier, bytes]) => ({ identifier, bytes }));
}
