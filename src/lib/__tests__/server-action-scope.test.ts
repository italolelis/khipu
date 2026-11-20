import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, globSync } from "node:fs";
import ts from "typescript";

/* ---------------------------------------------------------------------------
   A "use server" EXPORT IS A PUBLIC ENDPOINT, SO IT SAYS WHO IS ASKING.

   `scope-audit.test.ts` polices the other half of this: a query cannot be
   issued without a connection, and the connection rides on a scope. That
   leaves the door it cannot see. A server action is reachable from outside the
   process — Next gives every exported async function in a `"use server"`
   module an id the browser can post to — so the first line of one is where
   identity gets established, and an action that never resolves it is not a
   leak in a query, it is a query nobody asked to be allowed to make.

   THIS IS WRITTEN BECAUSE ONE WAS FOUND BY READING. `benchmarkOptions` in
   `app/prices/actions.ts` was the only export in its file with no
   `currentScope()` call, and what it returned was nearly nothing — which
   benchmark symbols have enough stored closes to plot. The fix is small; the
   finding is that "somebody will notice the next one" was the only thing
   standing behind the invariant, across seventeen files and a hundred and
   twenty-eight exports. This repository's answer to that is a test, so here it
   is.

   IT READS THE SYNTAX TREE, AND THE FIRST VERSION DID NOT. That version
   matched exports with a regex and found function bodies by counting braces
   over source with comments and string literals blanked, and it was wrong in
   the direction that reads as success:

     - A REGEX LITERAL IS NOT A STRING. `p.replace(/["']/g, "")` opened a
       quote that never closed, so the rest of the file was blanked and every
       export below it was never matched at all — not flagged, not counted,
       simply absent from an audit reporting green. The everyday `/\d{4}/`
       does the same with a brace, ending one body early or running it into
       the next one's `currentScope()`.
     - WHOLE EXPORT FORMS WERE INVISIBLE. `export async function ping<T>(x: T)`
       needs a `(` after the name and does not have one, so a generic action
       was unaudited and silent about it.
     - `export default async () => {}` WAS INVISIBLE TOO, and in the branch
       written for it: that branch wanted the word `function`, which an arrow
       does not have.
     - AND `>` IS NOT ALWAYS AN ANGLE BRACKET. The arrow in
       `export const f = async () => {}` drove the depth counter negative, so
       a correctly scoped arrow action reported as unscoped.

   Four defects, and the same few lexical facts under all of them — facts a
   hand-rolled scanner has to know and a parser already does: regex literals
   from division, generic parameters from comparisons, an arrow from a
   greater-than. `typescript` is a direct
   devDependency because the build needs it, so the tree costs nothing to ask
   for — and the checks below stop being about braces and become about
   declarations. WRITING THAT SCANNER CORRECTLY IS WRITING A LEXER, and a lexer
   whose bugs are silent passes is worse than no audit, because it reports the
   invariant as holding.

   IT LOOKS FOR THE RESOLUTION, NOT FOR A GUARD IT INVENTS. `currentScope()`
   and `currentUserId()` are the two functions that turn a request into an
   identity, and either one refusing is the refusal the callers already handle.
   A check demanding some new wrapper would have been a second mechanism to
   keep in step with the first.

   AN EXPORT WHOSE BODY IS NOT IN THE FILE IS REFUSED, NOT ASSUMED. A
   re-export — `export { handler } from "./impl"` — is an endpoint whose body
   the tree here does not contain, so there is nothing to check and no honest
   verdict to give. Following the import would make this a type-checker; saying
   nothing is how the second defect above happened. So it reports, and says
   what to do. Nothing in the app uses the form today.

   A GENUINELY PUBLIC ACTION IS A LEGITIMATE ANSWER and must stay writable —
   sign-in, a health probe, anything that by definition has no session yet.
   Same mechanism as the sibling audit: one comment above the export, carrying
   a reason a person wrote, in the diff that introduces it. What is not
   allowed is silence.

   WHAT THIS DOES NOT COVER, stated because a boundary nobody wrote down is
   indistinguishable from coverage: an inline `"use server"` inside a function
   body is also an action, and is not audited here. There are none, and the
   last test asserts that rather than trusting it, so the first one to arrive
   fails loudly instead of arriving unexamined.
--------------------------------------------------------------------------- */

/**
 * How a public action opts out, with its argument attached.
 *
 * Same prefix as the connection audit's marker, so that grepping `scope-audit`
 * finds every place someone claimed an exception, and deliberately a different
 * sentence: "reaches the client directly" and "answers without a session" are
 * different claims and one must never be mistaken for a licence for the other.
 */
const EXEMPT = "scope-audit: answers without a session because";

/** The two functions that turn a request into an identity. Either, or neither. */
const RESOLVERS = new Set(["currentScope", "currentUserId"]);

const DIRECTIVE = "use server";

/**
 * What the audit can say about one exported declaration.
 *
 * `opaque` is not a softer `unscoped`. One is an action that answers anyone;
 * the other is an action this file cannot see, and collapsing them would
 * either invent a finding or hide one.
 */
type Verdict = "resolves" | "unscoped" | "opaque";

type Action = {
  file: string;
  name: string;
  line: number;
  verdict: Verdict;
  /** Why an `opaque` verdict was reached, in the words the report uses. */
  opaqueBecause?: string;
  /** The comment block above the declaration, and its own line. */
  reason: string;
};

function parse(file: string, src: string): ts.SourceFile {
  return ts.createSourceFile(
    file, src, ts.ScriptTarget.Latest, /* setParentNodes */ true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/** The module's first statement is the directive, or the module is not one. */
function declaresServerModule(sf: ts.SourceFile): boolean {
  const first = sf.statements[0];
  return first !== undefined
    && ts.isExpressionStatement(first)
    && ts.isStringLiteral(first.expression)
    && first.expression.text === DIRECTIVE;
}

function isExported(st: ts.Statement): boolean {
  return ts.canHaveModifiers(st)
    && (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

/** Does anything in this subtree call `currentScope()` or `currentUserId()`? */
function resolvesIdentity(body: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      // `currentScope()` and, should anyone import it namespaced, `auth.currentScope()`.
      const name = ts.isIdentifier(callee) ? callee.text
        : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (RESOLVERS.has(name)) { found = true; return; }
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return found;
}

/**
 * The comment block immediately above a declaration, plus its own line.
 *
 * ITS OWN LINE IS INCLUDED SO THAT THIS MATCHES `scope-audit.test.ts`, whose
 * `reasonFor` seeds the block with the statement's line and therefore honours
 * a same-line `/* … *\/` marker. Both headers claim one shared exemption
 * mechanism; a marker accepted by one audit and ignored by the other would
 * make that claim false in the least visible way — the author sees a green
 * run from the audit they were thinking about.
 *
 * A COMMENT SHARING A LINE WITH CODE IS NOT A REASON, though, and that is the
 * other half of the same alignment: `// note` trailing the previous export
 * sits in this declaration's leading trivia, and the sibling's line walk stops
 * at the first line of code and so never sees it. Hence the filter.
 */
function reasonFor(src: string, sf: ts.SourceFile, node: ts.Node): string {
  const start = node.getStart(sf);
  const comments = (ts.getLeadingCommentRanges(src, node.getFullStart()) ?? [])
    .filter((r) => /^[ \t]*$/.test(src.slice(src.lastIndexOf("\n", r.pos - 1) + 1, r.pos)))
    .map((r) => src.slice(r.pos, r.end));

  const lineStart = src.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = src.indexOf("\n", start);
  return [...comments, src.slice(lineStart, lineEnd === -1 ? src.length : lineEnd)].join("\n");
}

/**
 * Every exported declaration in one module's source, with its verdict.
 *
 * Takes the source rather than reading it, so every form and every hazard can
 * be asserted against a fixture instead of against whichever real call site
 * happens to have the right shape this week. A test that needs a production
 * file to keep a defect in it cannot be written at all.
 */
function actionsIn(file: string, src: string): Action[] {
  const sf = parse(file, src);
  const found: Action[] = [];

  const add = (node: ts.Node, name: string, verdict: Verdict, opaqueBecause?: string) => {
    found.push({
      file, name, verdict, opaqueBecause,
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      reason: reasonFor(src, sf, node),
    });
  };

  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && isExported(st)) {
      /* AN OVERLOAD SIGNATURE IS NOT AN ACTION. It has no body by definition,
         so scoring it would report the implementation's own declaration twice
         — once correctly and once as unscoped. */
      if (!st.body) continue;
      add(st, st.name?.text ?? "default", resolvesIdentity(st.body) ? "resolves" : "unscoped");
      continue;
    }

    if (ts.isVariableStatement(st) && isExported(st)) {
      for (const d of st.declarationList.declarations) {
        const name = ts.isIdentifier(d.name) ? d.name.text : "(destructured)";
        const init = d.initializer;
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          add(st, name, resolvesIdentity(init.body) ? "resolves" : "unscoped");
        } else {
          /* An exported const that is not written as a function may still BE
             one — `export const f = wrap(handler)` — and the body is then
             somewhere this tree does not reach. */
          add(st, name, "opaque", "it is an exported value, not a function declared here");
        }
      }
      continue;
    }

    if (ts.isExportAssignment(st)) {
      const e = st.expression;
      if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
        add(st, "default", resolvesIdentity(e.body) ? "resolves" : "unscoped");
      } else {
        add(st, "default", "opaque", "it exports a value whose body is declared elsewhere");
      }
      continue;
    }

    if (ts.isExportDeclaration(st) && !st.isTypeOnly) {
      const names = st.exportClause && ts.isNamedExports(st.exportClause)
        ? st.exportClause.elements.filter((el) => !el.isTypeOnly).map((el) => el.name.text)
        : ["*"];
      for (const name of names) {
        add(st, name, "opaque", "it is re-exported, so its body is not in this module");
      }
    }
  }
  return found;
}

/** The files worth parsing: a server module has to contain the directive. */
function candidateFiles(): string[] {
  return globSync("src/**/*.{ts,tsx}")
    .filter((f) => !f.includes("__tests__"))
    .filter((f) => readFileSync(f, "utf8").includes(DIRECTIVE));
}

function serverActionFiles(): string[] {
  return candidateFiles().filter((f) => declaresServerModule(parse(f, readFileSync(f, "utf8"))));
}

/** Every exported declaration in every server module. */
function serverActions(): Action[] {
  return serverActionFiles().flatMap((f) => actionsIn(f, readFileSync(f, "utf8")));
}

/**
 * Every `"use server"` directive sitting at the head of a function body.
 *
 * A SEPARATE QUESTION FROM `declaresServerModule`, and asked of every file
 * that mentions the directive rather than only of server modules: an inline
 * action can live in an ordinary module, which is precisely the case a reader
 * checking the top of each file would never see.
 */
function inlineDirectivesIn(file: string, src: string): string[] {
  const sf = parse(file, src);
  const found: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isBlock(n) || ts.isModuleBlock(n)) {
      const first = n.statements[0];
      if (first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)
        && first.expression.text === DIRECTIVE) {
        found.push(`${file}:${sf.getLineAndCharacterOfPosition(first.getStart(sf)).line + 1}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** The ones that never ask who is calling and offer no reason for it. */
function unexplained(actions: Action[]): Action[] {
  return actions.filter((a) => a.verdict === "unscoped" && !a.reason.includes(EXEMPT));
}

/** The ones the audit cannot see, which no marker can speak for. */
function opaque(actions: Action[]): Action[] {
  return actions.filter((a) => a.verdict === "opaque");
}

const at = (a: Action) => `${a.file}:${a.line}  ${a.name}`;

/** A server module, assembled from its parts, for asserting one behaviour at a time. */
const module_ = (body: string) => `"${DIRECTIVE}";\nimport { currentScope } from "@/lib/auth/current";\n${body}`;

test("the audit reads the server modules it claims to audit", () => {
  /* A GUARD THAT EXAMINED NOTHING REPORTS GREEN, which is worse than no guard
     because it reads as a passing invariant. `globSync` resolves against the
     working directory, so from anywhere but the repo root this file finds no
     modules and every check below passes without looking at anything. */
  const files = serverActionFiles();
  const actions = serverActions();
  assert.ok(
    files.length > 10,
    `only ${files.length} server modules found — run from the repo root, `
      + `or the checks below prove nothing`,
  );
  assert.ok(
    actions.length > 100,
    `only ${actions.length} exported actions found in ${files.length} modules — `
      + `the walk has stopped recognising how this codebase declares them`,
  );
  // The file the audit was written for has to be in the set, or the set is wrong.
  assert.ok(
    actions.some((a) => a.file === "src/app/prices/actions.ts" && a.name === "benchmarkOptions"),
    "benchmarkOptions was not found — it is the action this audit exists for",
  );
});

test("every form of export this codebase can write is seen", () => {
  /* FINDING AN ACTION IS THE PART THAT FAILS QUIETLY. An action that is not
     recognised is not reported as unrecognised; it is absent, and the audit
     says green about a file it never read to the end. So every form is listed
     here with no scope in it, and every one has to come back named. A generic
     function and an exported arrow are not hypothetical: the regex this
     replaces missed the first and misjudged the second. */
  const forms = module_([
    "export async function plain() { return 1; }",
    "export async function generic<T>(x: T) { return x; }",
    "export const arrow = async (n: number) => { return n; };",
    "export const expr = async function (n: number) { return n; };",
    "export const terse = async () => 1;",
    "export default async function named() { return 1; }",
  ].join("\n"));

  /* `export default async () => {}` is its own form — an export assignment
     rather than a declaration — and it is the one the regex this replaces
     missed even in its `export default` branch, because that branch wanted the
     word `function`. It reports as `default`, which is the name the browser
     would post to. */
  const defaultArrow = module_("export default async () => { return 1; };");
  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", defaultArrow)).map((a) => a.name),
    ["default"],
    "a default-exported arrow action was not recognised",
  );
  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", module_("export default async () => { await currentScope(); };"))),
    [],
    "a scoped default-exported arrow action was reported anyway",
  );

  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", forms)).map((a) => a.name).sort(),
    ["arrow", "expr", "generic", "named", "plain", "terse"],
    "an export form was not recognised, which means it is unaudited rather than reported",
  );

  /* And the same forms, scoped, must all come back clean — an audit that
     cannot see a resolution is an audit nobody can keep green. */
  const scoped = module_([
    "export async function plain() { await currentScope(); }",
    "export async function generic<T>(x: T) { await currentScope(); return x; }",
    "export const arrow = async (n: number) => { await currentScope(); return n; };",
    "export const expr = async function () { await currentScope(); };",
    "export const terse = async () => (await currentScope()).userId;",
    "export default async function named() { await currentUserId(); }",
  ].join("\n"));
  assert.deepEqual(unexplained(actionsIn("fixture.ts", scoped)), []);
  assert.deepEqual(opaque(actionsIn("fixture.ts", scoped)), []);
});

test("a regex literal is not a string, and a brace inside one is not a block", () => {
  /* THE DEFECT THIS TEST EXISTS FOR, and it passed the audit 4/4 while hiding
     an unscoped action. `/["']/` opened a quote the scanner never saw closed,
     so it blanked the rest of the file and `leaky` was never matched at all.
     `/\d{4}/` is the same fact with a brace: one body ends early or swallows
     the next one's `currentScope()`. */
  const quoteInRegex = module_([
    "export async function scoped(p: string) {",
    "  const s = await currentScope();",
    `  return p.replace(/["']/g, "") + s.userId;`,
    "}",
    "export async function leaky(id: number) { return id; }",
  ].join("\n"));
  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", quoteInRegex)).map((a) => a.name),
    ["leaky"],
    "an export after a regex containing a quote was not audited",
  );

  const braceInRegex = module_([
    "export async function scoped(p: string) {",
    "  const s = await currentScope();",
    "  return /\\d{4}/.test(p) ? s.userId : null;",
    "}",
    "export async function leaky(id: number) { return id; }",
  ].join("\n"));
  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", braceInRegex)).map((a) => a.name),
    ["leaky"],
    "a brace inside a regex ran one action's body into the next",
  );
});

test("an export whose body is not in this module is refused, not assumed", () => {
  /* NO VERDICT IS THE ONE ANSWER THAT MUST NOT BE SILENT. The body of a
     re-export is not in this tree, so the audit can neither confirm a scope
     nor claim there is none — and quietly skipping it is exactly how a whole
     export form went unaudited before. It reports, with what to do about it. */
  const reexports = module_([
    `export { handler } from "./impl";`,
    `export * from "./more";`,
    "const local = async () => 1;",
    "export default local;",
    "export const wrapped = wrap(handler);",
  ].join("\n"));

  assert.deepEqual(
    opaque(actionsIn("fixture.ts", reexports)).map((a) => a.name).sort(),
    ["*", "default", "handler", "wrapped"],
    "an export with no visible body was passed over instead of refused",
  );
  for (const a of opaque(actionsIn("fixture.ts", reexports))) {
    assert.ok(a.opaqueBecause, `${a.name} was refused without saying why`);
  }

  // A type re-export is not an endpoint and must not be refused.
  assert.deepEqual(
    opaque(actionsIn("fixture.ts", module_(`export type { Draft } from "./impl";\nexport { type Other } from "./impl";`))),
    [],
    "a type-only re-export was treated as an unaudited endpoint",
  );
});

test("no server module re-exports an action, so the refusal above stays theoretical", () => {
  assert.deepEqual(
    opaque(serverActions()).map(at),
    [],
    `An export in a "use server" module whose body this audit cannot see:\n`
      + opaque(serverActions()).map((o) => `  ${at(o)} — ${o.opaqueBecause}`).join("\n")
      + `\n\nDeclare the action in the module that exports it, so that whether it`
      + `\nresolves a scope is a question this file can answer.`,
  );
});

test("the directive is the first statement, not a mention of one", () => {
  /* THREE MODULES UNDER `lib/` DISCUSS `"use server"` IN THEIR BLOCK COMMENTS,
     explaining what they were moved out of one in order to become testable. A
     grep for the literal calls all three server modules, which is three files
     that cannot be audited and three reasons to distrust the count — so the
     question is asked of the syntax tree, where a directive and a sentence
     about one are different kinds of thing. */
  const inProse = `/* A note about the \`"${DIRECTIVE}"\` modules. */\nimport { x } from "./x";\nexport async function leaky() { return x; }\n`;
  assert.equal(
    declaresServerModule(parse("fixture.ts", inProse)), false,
    "a module that only mentions the directive was audited as a server module",
  );
  assert.equal(
    declaresServerModule(parse("fixture.ts", `const s = "${DIRECTIVE}";\n`)), false,
    "the directive was recognised in a value rather than as a directive",
  );
  assert.equal(
    declaresServerModule(parse("fixture.ts", `/* a licence */\n"${DIRECTIVE}";\nexport async function a() {}\n`)), true,
    "a directive below a comment block was not recognised — every file here opens with one",
  );

  // And the three real modules, by name, so the exclusion is not theoretical.
  const files = serverActionFiles();
  for (const prose of ["src/lib/equity-news.ts", "src/lib/goals/records.ts", "src/lib/sources/run.ts"]) {
    assert.ok(
      readFileSync(prose, "utf8").includes(DIRECTIVE),
      `${prose} no longer mentions the directive — drop it from this check`,
    );
    assert.ok(!files.includes(prose), `${prose} was audited as a server module on the strength of a comment`);
  }
});

test("the exemption marker is load-bearing, not decoration", () => {
  /* THE CHECK IS ONLY AS GOOD AS ITS EXEMPTION PATH, and nothing in the app
     currently uses this one — both actions the audit found were fixed rather
     than declared, which is the right outcome and leaves the mechanism
     unexercised. So it is exercised here, in every direction: reported without
     a reason, accepted with one, accepted on the statement's own line as the
     sibling audit accepts it, and — the part a regex gets wrong — not accepted
     by a reason attached to something else. */
  const reason = `${EXEMPT} a health probe answers before anyone has signed in`;

  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", module_("export async function ping() { return 1; }"))).map((a) => a.name),
    ["ping"],
    "an action with no scope and no reason was not reported",
  );

  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", module_(`/* ${reason},\n   which is the condition it exists to report. */\nexport async function ping() { return 1; }`))),
    [],
    "a declared public action was reported anyway — the exemption does not work",
  );

  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", module_(`export async function ping() { return 1; } /* ${reason}. */`))),
    [],
    "a same-line marker was ignored here and is honoured by scope-audit.test.ts",
  );

  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", module_(
      `/* ${reason}. */\nexport async function declared() { return 1; }\n\nexport async function inherited() { return 2; }`,
    ))).map((a) => a.name),
    ["inherited"],
    "one marker excused the export below it as well — a reason is not transferable",
  );

  assert.deepEqual(
    unexplained(actionsIn("fixture.ts", module_(
      `export async function first() { await currentScope(); } // ${reason}\nexport async function second() { return 2; }`,
    ))).map((a) => a.name),
    ["second"],
    "a comment sharing a line with code excused the export below it",
  );
});

test("an inline directive inside a function body is found, wherever it hides", () => {
  /* THE FORM AND THE PLACE ARE TWO CLAIMS, so both are asserted. A block-level
     directive is an action Next will route to, and the module holding it need
     not be a server module at all — which is why the scan runs over every file
     that mentions the directive rather than over the audited set. A check that
     only looked inside server modules would miss the case that cannot be
     spotted by reading the top of a file. */
  const inNonServerModule = `export async function notAnAction() {\n  "${DIRECTIVE}";\n  return 1;\n}\n`;
  assert.equal(
    declaresServerModule(parse("fixture.ts", inNonServerModule)), false,
    "a module with only an inline directive is not a server module",
  );
  assert.deepEqual(
    inlineDirectivesIn("fixture.ts", inNonServerModule), ["fixture.ts:2"],
    "an inline directive in an ordinary module was not found",
  );

  const arrow = `const f = async () => {\n  "${DIRECTIVE}";\n  return 1;\n};\n`;
  assert.deepEqual(
    inlineDirectivesIn("fixture.ts", arrow), ["fixture.ts:2"],
    "an inline directive in an arrow body was not found",
  );

  // A module's own directive is a module directive, not an inline one.
  assert.deepEqual(
    inlineDirectivesIn("fixture.ts", module_("export async function a() { await currentScope(); }")), [],
    "a server module's own directive was reported as an inline action",
  );
});

test("no inline directive hides a server action inside a function body", () => {
  /* THE BOUNDARY, ASSERTED RATHER THAN WRITTEN DOWN AND FORGOTTEN. Next makes
     an action out of a `"use server"` directive inside a function body too, and
     the audit above only walks module-level exports. There are none today; the
     first one to arrive should fail here rather than become the one shape
     nobody is checking. */
  const inline = candidateFiles().flatMap((f) => inlineDirectivesIn(f, readFileSync(f, "utf8")));

  assert.deepEqual(
    inline, [],
    `An inline "${DIRECTIVE}" action, which the audit above does not walk:\n`
      + inline.map((i) => `  ${i}`).join("\n")
      + `\n\nMove it to a module-level export in a "${DIRECTIVE}" module, or teach`
      + `\nthis audit the form — but do not leave it as the one shape nothing checks.`,
  );
});

test("every server action resolves an identity, or says why it does not", () => {
  const offenders = unexplained(serverActions());

  assert.deepEqual(
    offenders.map(at),
    [],
    `A "${DIRECTIVE}" export that never asks who is calling:\n`
      + offenders.map((o) => `  ${at(o)}()`).join("\n")
      + `\n\nCall currentScope() first, as every other action does — its refusal is the`
      + `\none the callers already handle. If the action is genuinely public, say why`
      + `\nabove it with: ${EXEMPT} …`,
  );
});
