import assert from "node:assert/strict";
import { test } from "node:test";
import { globSync, readFileSync } from "node:fs";
import ts from "typescript";
import { loadSpec, METHODS } from "@/api/spec";

/* ---------------------------------------------------------------------------
   THE OPERATIONS NO TOKEN CAN CALL, AND WHY (ADR-0010 § "Operations no token can
   call"). The ADR says they "are left out of the spec, and the parity test names
   each one with its reason". This is that test.

   IT READS BOTH WAYS. A Service Operation declared `sessionOnly` must be on the
   list below with a reason, so a new one cannot slip in unexplained; an entry
   here must still be a real `sessionOnly` Operation, so a reason cannot outlive
   what it explains; and none of them may be an `operationId` in the spec, so the
   one place a token would learn the route exists never names it.

   WHAT IT DOES NOT CLAIM: that every other Operation is in the spec. Page-only
   reads (the Import screen's data, the app bar's job feed) are Operations that an
   agent has no use for; whether an API operation exists for one is a product
   decision, not a parity failure.
--------------------------------------------------------------------------- */

const WITHHELD: Record<string, string> = {
  createToken: "Creating a token: a stolen token must not be able to mint more of itself.",
  listTokens: "Listing tokens: it is the inventory a thief would use to choose which to revoke or copy.",
  revokeToken: "Revoking a token: a stolen token must not be able to lock its owner's other tokens out.",
  listTokenChanges: "What a token changed: shown to the signed-in owner when deciding to revoke it.",
  revokeAllTokens:
    "Revoking every token at once: run by the account-security changes (ADR-0040), and a stolen token must not be able to lock its owner's other tokens out.",
  saveConnection:
    "Storing a Connection's credentials: a bank password handed to an agent passes through a model's context, and a stolen token must not be able to replace the key a sync runs on.",
  connectOpenRouter:
    "Storing the OpenRouter key: the AI provider's credential, which an agent must not be able to replace or read back through a model's context.",
  saveOpenRouterKey:
    "Storing a verified OpenRouter key: the write half of `connectOpenRouter`, refused to every token for the same reason, so a stolen one cannot replace the key a model call runs on.",
  generateBankApplicationKey:
    "Making the bank-connections key: the private half is stored sealed and is the master credential every bank read is signed with, and a stolen token must not be able to be the one that decides which key that is.",
  rotateBankApplicationKey:
    "Replacing the bank-connections key: until the owner uploads the new public half every bank read fails, so a stolen token able to rotate it would lock the owner out of all of their banks.",
  removeBankApplication:
    "Removing the bank-connections application: it destroys the sealed key and ends every bank session at the vendor, a lock-out stronger than rotating the key, so a stolen token must not be able to do it.",
  storeBankApplicationKey:
    "Storing a freshly sealed bank-connections key: the write half of generate and rotate, refused to every token for the same reason, so it cannot be called with a key the caller chose.",
  connectSource:
    "Connecting a Source: tests and stores credentials, so it is `saveConnection`'s caller and is refused before the bank is contacted, or a token could probe credentials against it.",
  accountOverview:
    "Reading the account: it lists the enrolled second factors and identities, the inventory a thief would use to choose what to attack, and it needs the session's own Auth0 subject, which a token does not have.",
  changeName:
    "Changing the sign-in name at Auth0: the identity is the root every token hangs from, and a stolen token must not be able to rewrite who the owner is.",
  changeEmail:
    "Changing the sign-in email: the address is how account recovery works, so a stolen token able to move it could take the account from its owner.",
  requestPasswordReset:
    "Sending a password-reset link: refused to every token so a stolen one cannot be used to trigger mail or to probe the owner's address; the reset is the owner's, from a session.",
  startTwoFactorEnrolment:
    "Starting two-factor enrolment: it issues a one-time Auth0 URL that adds a way into the account, which a stolen token must not be able to mint.",
  removeTwoFactor:
    "Removing a second factor: a stolen token must not be able to weaken the owner's sign-in, and removing the last one locks the owner out for good.",
  signInMethods:
    "Reading the sign-in methods: the list of passkeys, Google and email codes that get into the account is the inventory a thief would choose from, and it needs the session's own Auth0 subject, which a token does not have.",
  removeSignInMethod:
    "Removing a sign-in method: a stolen token must not be able to take away the owner's ways in, and removing the last one locks the owner out for good.",
  recordPasskeyAdded:
    "Recording that a passkey was added: the proxy writes it as the sign-in service's own routes enrol one (X-2189e3ed8c), and the log entry is refused to a token so it cannot forge the audit trail of an addition.",
  startGoogleLink:
    "Starting to link a Google login: it creates the one-time proof that lets a different email join this user, which a stolen token must never be able to mint.",
  completeGoogleLink:
    "Finishing a Google link: it attaches a new way in to the account on the strength of a server-held one-time intent, which only the browser that started it can present, so no token may call it.",
  signOutEverywhere:
    "Signing out everywhere: it ends every session and revokes every token (ADR-0040), so a stolen token able to call it could sign the owner out of their own Khipu at will.",
  recordAccountChange:
    "Recording an account change Auth0 has accepted: it is the local half of the five account Operations above and is refused to a token for the same reason, so it cannot be used to forge the audit trail of one.",
};

/* ADR-0010 NAMES THREE GROUPS no token may call, and `sessionOnly` is for those and
   nothing else. Every WITHHELD entry is filed under one, and the test below refuses
   an entry with none: "a screen's composition" is not a reason a token cannot read
   it, only a reason nobody built the route, and that belongs on UI_ONLY. */
const GROUPS: Record<string, "token management" | "Auth0 account security" | "credential storage"> = {
  createToken: "token management", listTokens: "token management", revokeToken: "token management",
  listTokenChanges: "token management", revokeAllTokens: "token management",
  signOutEverywhere: "Auth0 account security",
  accountOverview: "Auth0 account security", changeName: "Auth0 account security",
  changeEmail: "Auth0 account security", requestPasswordReset: "Auth0 account security",
  startTwoFactorEnrolment: "Auth0 account security", removeTwoFactor: "Auth0 account security",
  recordAccountChange: "Auth0 account security",
  signInMethods: "Auth0 account security", removeSignInMethod: "Auth0 account security",
  recordPasskeyAdded: "Auth0 account security", startGoogleLink: "Auth0 account security",
  completeGoogleLink: "Auth0 account security",
  saveConnection: "credential storage", connectOpenRouter: "credential storage", connectSource: "credential storage",
  saveOpenRouterKey: "credential storage",
  generateBankApplicationKey: "credential storage", rotateBankApplicationKey: "credential storage",
  removeBankApplication: "credential storage",
  storeBankApplicationKey: "credential storage",
};

test("EVERY WITHHELD ENTRY NAMES ONE OF ADR-0010'S THREE GROUPS", () => {
  assert.deepEqual(Object.keys(GROUPS).sort(), Object.keys(WITHHELD).sort());
});

type Declared = { operationName?: unknown; sessionOnly?: unknown };

async function declared(): Promise<Map<string, boolean>> {
  const files = globSync("src/services/*.ts").filter((f) => !f.endsWith("operation.ts")).sort();
  assert.ok(files.length >= 8, `the parity check read ${files.length} services; the glob lost its place`);
  const found = new Map<string, boolean>();
  for (const f of files) {
    const mod = (await import(`@/${f.slice("src/".length)}`)) as Record<string, unknown>;
    for (const exp of Object.values(mod)) {
      if (typeof exp !== "function") continue;
      const op = exp as Declared;
      if (typeof op.operationName === "string") found.set(op.operationName, op.sessionOnly === true);
    }
  }
  return found;
}

test("EVERY sessionOnly OPERATION IS NAMED WITH ITS REASON, AND EVERY REASON NAMES ONE", async () => {
  const ops = await declared();
  assert.ok(ops.has("listJobs") && ops.has("requestSync"), "the check did not see the Services it exists to audit");
  const sessionOnly = [...ops].filter(([, only]) => only).map(([name]) => name).sort();
  assert.deepEqual(sessionOnly, Object.keys(WITHHELD).sort());
  for (const [name, why] of Object.entries(WITHHELD)) assert.ok(why.length > 30, `${name} has no real reason`);
});

test("NO sessionOnly OPERATION IS IN THE SPEC", async () => {
  const ids = new Set<string>();
  for (const item of Object.values(loadSpec().paths)) {
    for (const m of METHODS) { const id = item[m]?.operationId; if (id) ids.add(id); }
  }
  assert.ok(ids.size > 20 && ids.has("createSync"), "the spec read looks empty");
  for (const name of Object.keys(WITHHELD)) assert.equal(ids.has(name), false, `${name} is in the spec`);
  for (const [name, only] of await declared()) {
    if (ids.has(name)) assert.equal(only, false, `${name} is in the spec and is sessionOnly`);
  }
});

/* ---------------------------------------------------------------------------
   EVERY SERVER ACTION CALLS AN OPERATION, AND THAT OPERATION IS ACCOUNTED FOR
   (khipu-private#258, ADR-0009). An action is a driving adapter; if one did its work itself
   or called an Operation nobody declared, the UI would have a mutation path the
   spec, the audit log and the token rules never hear about.

   "ACCOUNTED FOR" IS ONE OF THREE THINGS, and each is written down:
     - the Operation is an `operationId` in the spec (an API caller has it);
     - it is `sessionOnly` and named in WITHHELD above, with its reason;
     - it is UI-only and named in UI_ONLY below, with its reason: a read or a
       write whose only caller is a screen, where an API operation is a product
       decision and not a parity failure. Each entry argues why an agent has no
       use for it.

   IT READS THE SYNTAX TREE, like its siblings, and asserts its own reach: it
   must find more than a hundred actions and name known ones, or it has lost its
   place and every check below is green over nothing.
--------------------------------------------------------------------------- */

const UI_ONLY: Record<string, string> = {
  getOverview: "The overview screen's composition of every gauge, chart and the health score. What an agent needs from it is served: the ranked signals by `GET /signals`, runway and idle cash by `GET /cash-position`, and the rest by the feature reads, each with its own Permission.",
  getMoneyFlow: "The overview's money flow over a timeframe the screen's picker chose, with the picker's calendar: a composition for one control. An agent reads the same months from `GET /cashflow-months` and each month from `GET /cashflow-months/{month}`.",
  getFrame: "The dashboard chrome's counts behind the Sync button, the profile and the command palette's account names: layout data with no figure an agent cannot read from the feature reads (`GET /profile`, `GET /jobs`).",
  getOnboarding: "Where a new reader is in setup, as the checklist screen draws it: every step is a fact an agent reads from the feature resources.",
  getInsights: "The insights screen's composition of the signals, the cached advice and whether a model is connected: the API serves the parts, `GET /signals` and `GET /advice`.",
  getSettings: "One Settings panel's composition of connections, AI configuration or profile: each part has its own resource and Permission, and a token must not read the credential list through a screen's composition.",
  getRulesPage: "The Categories and rules tab's composition of the categories, the rules in the order they apply and the transaction count: an agent reads each from its own resource (`GET /categories`, `GET /rules`) with its own Permission.",
  resolveHeldProposals: "Approve or dismiss the patterns a sort held back, as Needs review lists them. An agent already has the proposals in the sorting's reply and writes a chosen one with `acceptRuleProposals`; the held list is the screen's memory of that reply.",
  dismissFinishedJobs: "The app bar's clear-all, a UI convenience; an agent dismisses a job by id with `dismissJob`.",
  setSubscriptionKind: "A named patch of `updateSubscription` (kind only), kept as its own Operation so the audit row says what the screen's control did; an API caller sends the patch.",
  endSubscription: "A named patch of `updateSubscription` (an end date), kept separate so the audit row reads as a cancellation; an API caller sends the patch.",
  reviveSubscription: "A named patch of `updateSubscription` (clear the end date), kept separate so the audit row reads as a revival; an API caller sends the patch.",
  listRuleCategories: "The rule editor's dropdown: the same categories `getCategories` returns, in the shape one control wants, with a different Permission (rules.read).",
  saveResearchedValuation: "Records a model's estimate as method `model` after the screen showed it to the owner. The API's valuation research ends in the owner's own `saveValuation`; a token must not be able to write a model-method figure.",
  getGoalSuggestionsPanel: "The Goals screen Assist: the stored suggestions, whether a model key exists and the sentence for why a press would be refused. The API serves the parts: GET /goal-suggestions, and a refusal on POST /goal-suggestions.",
  acceptGoalSuggestion: "The one click that creates a Goal from a suggestion, built from the candidate as Khipu computes it now. An API caller is the owner and creates the Goal it wants with `POST /goals`, reading the candidates from `GET /goal-suggestions`; this Operation exists so the screen cannot create a figure that has gone stale.",
  completeFirstRun: "The two questions a new person answers before any page: currency and country. An API caller is the owner and sets both with `PATCH /profile`; this Operation exists so the first-run screen can refuse a country no tax pack declares.",
  getTransactionFiling: "The transaction drawer's one-row composition: how a row is filed and why, and how many of its merchant's rows share its Category. An agent reads the row from `GET /transactions`, the Rules from `GET /rules`, and previews a change with `POST /transactions/{id}/categorisations?dry_run=true`.",
  setRailState: "Remembers whether the sidebar rail is collapsed: a browser-session preference with no figure behind it and nothing an agent can use.",
  switchBankToConnection: "Moves bunq from its API to the bank connection: irreversible, made after reading five conditions on the screen, and followed by revoking a key in another application. The Operation refuses unless every condition holds, so an agent could add nothing but the click, which is the reader's.",
  confirmBankKeyRevoked: "Ends the reminder to revoke the retired API key in the bunq app. Only the reader knows whether they did, in an application an agent cannot see.",
  startBankConsent: "Starts a permission at the reader's bank: its answer is a URL the reader must open in their own browser, sign in at the bank and return through the callback under their session. An agent could only hand the URL to the owner, who starts it from Settings; the banks and their state are served by `GET /banks` and `GET /bank-connections`.",
  /* --- #160 --- */
  getWrappedShare: "The PNG behind Wrapped's share sheet, for the reader's own device share sheet, clipboard or download: an agent has no share sheet, and every value the image can carry (the rates, the return, the country count, the top Category, the animal) is in `GET /wrapped/{year}` already.",
  /* --- end #160 --- */
  /* --- #161 --- */
  dismissWrappedNotice: "Hides the Overview's notice that a Wrapped year is ready, for that year: a screen's notice, which an agent never sees. Whether a year is open or wrapped is in `GET /wrapped/{year}`, whose two 404s say which.",
  /* --- end #161 --- */
};

const DIRECTIVE = "use server";

type ActionCalls = { file: string; action: string; operations: string[] };
type OpInfo = Map<string, { name: string; sessionOnly: boolean }>;

/**
 * For each exported function in an adapter module, the Service exports it calls,
 * as the names they are exported under (an `import { a as b }` is `a`), following
 * calls into the module's own helper functions (`previewMove`) so an action that
 * delegates inside its file is not mistaken for one that calls nothing. A
 * namespace import (`svc.op()`) is followed by its member name; the calls it
 * cannot see are ones through an alias or a destructure, which no adapter makes.
 * `needsDirective` is true for server actions and false for API handlers.
 */
export function callsOf(file: string, src: string, needsDirective = true): ActionCalls[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const first = sf.statements[0];
  const directive = !!(first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)
    && first.expression.text === DIRECTIVE);
  if (needsDirective && !directive) return [];

  const namespaces = new Set<string>(); // `import * as svc from "@/services/x"`: svc.op(...)
  const imported = new Map<string, string>(); // local name -> exported name, from @/services/*
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (!st.moduleSpecifier.text.startsWith("@/services/")) continue;
    const nb = st.importClause?.namedBindings;
    if (nb && ts.isNamespaceImport(nb)) namespaces.add(nb.name.text);
    if (nb && ts.isNamedImports(nb)) {
      for (const el of nb.elements) imported.set(el.name.text, (el.propertyName ?? el.name).text);
    }
  }

  const fnBody = (st: ts.Statement): { name: string; body: ts.Node; exported: boolean }[] => {
    const exported = ts.canHaveModifiers(st)
      && (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(st) && st.body) return [{ name: st.name?.text ?? "default", body: st.body, exported }];
    if (!ts.isVariableStatement(st)) return [];
    return st.declarationList.declarations.map((d) => {
      const init = d.initializer;
      const fn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
      return { name: ts.isIdentifier(d.name) ? d.name.text : "(destructured)", body: fn ? init.body : d, exported };
    });
  };
  const local = new Map<string, ts.Node>();
  for (const st of sf.statements) for (const f of fnBody(st)) local.set(f.name, f.body);

  const calls = (body: ts.Node, seen: Set<string>): string[] => {
    const out = new Set<string>();
    const visit = (n: ts.Node) => {
      /* A REFERENCE, NOT ONLY A CALL: the API's AI handlers pass the Operation to a
         factory (`starts(requestRulesOp)`), and a check that wanted `op(...)` would
         report them as calling nothing. */
      if (ts.isIdentifier(n) && !ts.isImportSpecifier(n.parent)) {
        if (imported.has(n.text)) out.add(imported.get(n.text)!);
        else if (local.has(n.text) && !seen.has(n.text) && ts.isCallExpression(n.parent)) {
          seen.add(n.text);
          for (const x of calls(local.get(n.text)!, seen)) out.add(x);
        }
      } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && namespaces.has(n.expression.text)) {
        out.add(n.name.text);
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    return [...out];
  };

  const found: ActionCalls[] = [];
  for (const st of sf.statements) {
    for (const f of fnBody(st)) {
      if (f.exported) found.push({ file, action: f.name, operations: calls(f.body, new Set([f.name])) });
    }
  }
  return found;
}

/**
 * Service export name -> Operation. Two kinds, because the Service layer has two:
 * `defineOperation` values (they carry `operationName` and `sessionOnly` at run
 * time) and hand-written functions that check `assertMay` themselves because their
 * body is not a transaction (`requestSync`, `stageImport`). The second kind is read
 * from the syntax tree: an exported function that calls `assertMay`.
 */
async function operationsByExport(): Promise<OpInfo> {
  const out: OpInfo = new Map();
  for (const f of globSync("src/services/*.ts").filter((x) => !x.endsWith("operation.ts"))) {
    const mod = (await import(`@/${f.slice("src/".length)}`)) as Record<string, unknown>;
    for (const [exp, v] of Object.entries(mod)) {
      const op = v as Declared;
      if (typeof v === "function" && typeof op.operationName === "string") {
        out.set(exp, { name: op.operationName, sessionOnly: op.sessionOnly === true });
      }
    }
    const sf = ts.createSourceFile(f, readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true);
    for (const st of sf.statements) {
      if (!ts.isFunctionDeclaration(st) || !st.body || !st.name) continue;
      const exported = (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      let guarded = false;
      const visit = (n: ts.Node) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "assertMay") guarded = true;
        ts.forEachChild(n, visit);
      };
      visit(st.body);
      if (exported && guarded) out.set(st.name.text, { name: st.name.text, sessionOnly: false });
    }
  }
  return out;
}

function realActions(): ActionCalls[] {
  const files = globSync("src/app/**/*.{ts,tsx}").filter((f) => !f.includes("__tests__"))
    .filter((f) => readFileSync(f, "utf8").includes(DIRECTIVE));
  return files.flatMap((f) => callsOf(f, readFileSync(f, "utf8")));
}

/**
 * The Service exports a SPEC operation reaches: the API handlers named by an
 * `operationId` in the spec, and what each calls. This is how "is this Operation
 * in the spec" is answered, rather than by comparing names, because a handler may
 * be named for the resource (`createSync`) and call a differently named Operation
 * (`requestSync`): the spec says what a caller can do, the handler says what that does.
 */
function apiReach(ids: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const f of globSync("src/api/handlers/*.ts")) {
    for (const h of callsOf(f, readFileSync(f, "utf8"), false)) {
      if (ids.has(h.action)) for (const e of h.operations) out.add(e);
    }
  }
  return out;
}

function specIds(): Set<string> {
  const ids = new Set<string>();
  for (const item of Object.values(loadSpec().paths)) {
    for (const m of METHODS) { const id = item[m]?.operationId; if (id) ids.add(id); }
  }
  return ids;
}

/** Why each action fails the contract; [] when none. Pure, so it can be shown to fail. */
export function parityProblems(
  actions: ActionCalls[], ops: OpInfo, inSpec: Set<string>, uiOnly: Record<string, string>,
): string[] {
  const problems: string[] = [];
  for (const a of actions) {
    const called = a.operations.filter((e) => ops.has(e));
    if (!called.length) {
      problems.push(`${a.file}: ${a.action} calls no Operation`);
      continue;
    }
    for (const e of called) {
      const { name, sessionOnly } = ops.get(e)!;
      const accounted = inSpec.has(e) || (sessionOnly && name in WITHHELD) || name in uiOnly;
      if (!accounted) problems.push(`${a.file}: ${a.action} calls ${name}, which is not in the spec, sessionOnly, or UI_ONLY`);
    }
  }
  return problems;
}

test("THE ACTION AUDIT READS WHAT IT CLAIMS TO", () => {
  const actions = realActions();
  assert.ok(actions.length > 100, `only ${actions.length} actions found; the walk lost its place`);
  const has = (file: string, name: string) => actions.some((a) => a.file === file && a.action === name);
  assert.ok(has("src/app/actions.ts", "setCategory"), "setCategory not found");
  assert.ok(has("src/app/jobs/actions.ts", "dismissJobs"), "dismissJobs not found");
  assert.ok(has("src/app/account/tokens/actions.ts", "createAccessToken"), "createAccessToken not found");
});

test("EVERY SERVER ACTION CALLS AN OPERATION THAT IS IN THE SPEC, sessionOnly, OR UI_ONLY", async () => {
  const problems = parityProblems(realActions(), await operationsByExport(), apiReach(specIds()), UI_ONLY);
  assert.deepEqual(problems, []);
});

test("EVERY UI_ONLY ENTRY IS A REAL, UNREACHABLE OPERATION AN ACTION CALLS, WITH A REASON", async () => {
  const ops = await operationsByExport();
  const reach = apiReach(specIds());
  /* CALLED BY AN ACTION OR BY A PAGE: the screen-composition reads (`getOverview`,
     `getSettings`...) are called by server components, which are not actions and so
     are not audited above, but a UI_ONLY entry must still be a live screen caller. */
  const pages = globSync("src/app/**/*.{ts,tsx}").filter((f) => !f.includes("__tests__"))
    .flatMap((f) => callsOf(f, readFileSync(f, "utf8"), false));
  const used = new Set([...realActions(), ...pages].flatMap((a) => a.operations));
  for (const [name, why] of Object.entries(UI_ONLY)) {
    assert.ok(why.length > 30, `${name} has no real reason`);
    assert.ok(ops.has(name), `${name} is not an Operation any more`);
    assert.ok(used.has(name), `${name} is called by no action or page any more`);
    assert.equal(reach.has(name), false, `${name} is reachable from the spec now; drop it from UI_ONLY`);
    assert.equal(name in WITHHELD, false, `${name} is on both lists`);
  }
});

/* ---- the check can fail, shown against fixtures and then on the real thing ---- */

const FIXTURE_OPS: OpInfo = new Map([
  ["inSpecOp", { name: "inSpecOp", sessionOnly: false }],
  ["hiddenOp", { name: "hiddenOp", sessionOnly: false }],
  ["tokenOp", { name: "tokenOp", sessionOnly: true }],
]);
const action = (body: string, imports = `import { inSpecOp, hiddenOp, tokenOp } from "@/services/x";`) =>
  callsOf("src/app/x/actions.ts", `"use server";\n${imports}\n${body}`);

test("A CLEAN ACTION PASSES THE PARITY CHECK", () => {
  const a = action(`export async function go() { return inSpecOp({}); }`);
  assert.deepEqual(parityProblems(a, FIXTURE_OPS, new Set(["inSpecOp"]), {}), []);
});

test("AN ACTION THAT CALLS NO OPERATION FAILS", () => {
  const a = action(`export async function go() { return 1; }`);
  assert.match(parityProblems(a, FIXTURE_OPS, new Set(), {}).join(), /go calls no Operation/);
});

test("AN ACTION CALLING AN OPERATION NEITHER IN THE SPEC NOR DECLARED FAILS", () => {
  const a = action(`export async function go() { return hiddenOp({}); }`);
  assert.match(parityProblems(a, FIXTURE_OPS, new Set(["inSpecOp"]), {}).join(), /hiddenOp.*not in the spec/);
  assert.deepEqual(parityProblems(a, FIXTURE_OPS, new Set(["inSpecOp"]), { hiddenOp: "a declared reason" }), []);
});

test("A sessionOnly OPERATION MUST BE ON THE WITHHELD LIST TO PASS", () => {
  const a = action(`export async function go() { return tokenOp({}); }`);
  assert.match(parityProblems(a, FIXTURE_OPS, new Set(), {}).join(), /tokenOp/);
});

test("THE CALL IS SEEN THROUGH AN ALIAS, A NAMESPACE, A LOCAL HELPER AND A BARE REFERENCE", () => {
  const ops = (src: string, imports?: string) => action(src, imports)[0].operations;
  assert.deepEqual(ops(`export async function go() { return z({}); }`, `import { inSpecOp as z } from "@/services/x";`), ["inSpecOp"]);
  assert.deepEqual(ops(`export async function go() { return svc.hiddenOp({}); }`, `import * as svc from "@/services/x";`), ["hiddenOp"]);
  assert.deepEqual(ops(`async function help() { return hiddenOp({}); }\nexport async function go() { return help(); }`), ["hiddenOp"]);
  assert.deepEqual(ops(`export const go = starts(inSpecOp);`), ["inSpecOp"]);
});

test("A COMMENT OR A STRING NAMING AN OPERATION IS NOT A CALL", () => {
  const a = action(`export async function go() { /* inSpecOp({}) */ return "inSpecOp()"; }`);
  assert.deepEqual(a[0].operations, []);
});

test("ON THE REAL REPOSITORY, A NEW ACTION THAT CALLS NOTHING IS CAUGHT", async () => {
  const mutated = [...realActions(), ...callsOf("src/app/new/actions.ts", `"use server";\nexport async function sneaky() { return 1; }`)];
  const problems = parityProblems(mutated, await operationsByExport(), apiReach(specIds()), UI_ONLY);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /sneaky/);
});

test("AND DROPPING A UI_ONLY ENTRY IS CAUGHT", async () => {
  const { setRailState: _gone, ...rest } = UI_ONLY;
  const problems = parityProblems(realActions(), await operationsByExport(), apiReach(specIds()), rest);
  assert.match(problems.join(), /setRailState/);
});
