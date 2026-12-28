import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { callApi } from "@/api/__tests__/harness";
import { createAuthenticate } from "@/api/authenticate";
import type { Route } from "@/api/router";
import { globalScope, scopeFor } from "@/lib/scope";
import { signOutEverywhere } from "@/services/account";
import {
  appSessionLive, authorizeAppSession, endAppSession, exchangeAppCode, listAppSessions, refreshAppSession,
  type SignInMode,
} from "@/services/app-sessions";
import { OperationNotFound, PermissionDenied, sessionContext, type Actor } from "@/services/operation";
import { SignInAgain } from "@/services/recent-sign-in";
import { createToken, hashToken } from "@/services/tokens";

/* ---------------------------------------------------------------------------
   APP SESSIONS THROUGH THEIR SERVICE AND THE API (ADR-0045). What is proved is what
   the ADR decides: how long each part lasts, that a refresh whose answer was lost can be
   retried, that a token held by two parties ends the App Session for both, and that the
   owner's cutoff and the sign-in mode end it at every door.

   The access token is always tried on the real `/api`, never by reading a row. The clock
   is the test's (`mock.timers`), since every limit here is one. Runs on both adapters.
--------------------------------------------------------------------------- */

const DAY = 86_400;
const MODE: SignInMode = "single-user"; // what this suite's environment resolves to
const VERIFIER = "a".repeat(43);
const challengeOf = (v: string) => createHash("sha256").update(v).digest("base64url");
const now = () => Math.floor(Date.now() / 1000);

mock.timers.enable({ apis: ["Date"], now: Date.now() });
const pass = (seconds: number) => mock.timers.tick(seconds * 1000);

const made: string[] = [];
after(async () => { for (const id of made) await globalScope().shared.identities.remove(id); });

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `app-${scope.userId}@example.invalid` });
  made.push(scope.userId);
  return scope;
}
type S = Awaited<ReturnType<typeof reader>>;

const authorize = (scope: S, input: Partial<Parameters<typeof authorizeAppSession>[1]> = {}) =>
  authorizeAppSession(sessionContext(scope), {
    codeChallenge: challengeOf(VERIFIER), deviceName: "Phone", mode: MODE, signIn: { auth: "off" },
    sessionCreatedAt: now(), ...input,
  });
const exchange = (code: string, verifier = VERIFIER, mode: SignInMode = MODE) => exchangeAppCode({ code, verifier, mode });
const refresh = (refreshToken: string, mode: SignInMode = MODE) => refreshAppSession({ refreshToken, mode });

async function signIn(scope: S) {
  const { id, code } = await authorize(scope);
  const tokens = await exchange(code);
  assert.ok(tokens, "the code was not exchanged");
  return { id, ...tokens };
}

const call = (token: string, method = "GET", path = "/api/profile", json?: unknown) =>
  callApi(method, path, { headers: { authorization: `Bearer ${token}` }, json });
const works = async (token: string) => (await call(token)).status === 200;
const audit = async (scope: S) => (await scope.store.audit.list(50)).map((r) => [r.actor, r.operation, r.target]);

test("A CODE BECOMES AN APP SESSION THAT CALLS THE API AS ITS READER, and only hashes are kept", async () => {
  const scope = await reader();
  const s = await signIn(scope);
  assert.match(s.accessToken, /^khipu_app_[A-Za-z0-9_-]{43}$/);
  assert.match(s.refreshToken, /^khipu_apr_[A-Za-z0-9_-]{43}$/);
  assert.equal(s.expiresIn, 900);

  const r = await call(s.accessToken, "GET", "/api/token");
  assert.equal(r.status, 200);
  const body = r.body as { kind: string; name: string; permissions: string[] };
  assert.equal(body.kind, "APP_SESSION");
  assert.equal(body.name, "Phone");
  assert.ok(body.permissions.includes("khipu.sources.write"), "every Permission, as a cookie session has");

  const [row] = await scope.store.appSessions.list();
  assert.equal(row!.id, s.id);
  assert.equal(row!.deviceName, "Phone");
  assert.equal(row!.signedInAt, now());
  assert.ok(!JSON.stringify(row).includes(s.refreshToken));
});

test("THE LOG TIES THE READER'S ACT TO THE DEVICE, and a write from it carries its id", async () => {
  const scope = await reader();
  const s = await signIn(scope);
  const r = await call(s.accessToken, "POST", "/api/categories", { name: "Books", bucket: "variable" });
  assert.equal(r.status, 201, JSON.stringify(r.body));

  const rows = await scope.store.audit.list(10);
  assert.deepEqual(rows.map((x) => [x.actor, x.actorId, x.operation]).reverse(), [
    ["SESSION", null, "authorizeAppSession"],
    ["SYSTEM", null, "createAppSession"],
    ["APP_SESSION", s.id, "createCategory"],
  ]);
  assert.deepEqual(rows.slice(1).map((x) => x.target), [`app-session:${s.id}`, `app-session:${s.id}`]);
});

test("the device name is trimmed and cut at 80 characters, and one of nothing is refused", async () => {
  const scope = await reader();
  await authorize(scope, { deviceName: `  ${"é".repeat(100)}  ` }).then((a) => exchange(a.code));
  const [row] = await scope.store.appSessions.list();
  assert.equal(row!.deviceName, "é".repeat(80));
  await assert.rejects(authorize(scope, { deviceName: " ‮\n " }), /needs a name/);
});

test("AUTHORIZING ASKS FOR A RECENT SIGN-IN, and for a session that can say when it began", async () => {
  const scope = await reader();
  await assert.rejects(authorize(scope, { signIn: { auth: "on", signedInAt: now() - 16 * 60 } }), SignInAgain);
  await assert.rejects(authorize(scope, { signIn: { auth: "on", signedInAt: null } }), SignInAgain);
  await assert.rejects(authorize(scope, { sessionCreatedAt: null }), SignInAgain);
  await authorize(scope, { signIn: { auth: "on", signedInAt: now() - 14 * 60 } });
});

test("NO TOKEN CAN MINT AN APP SESSION, not even another App Session", async () => {
  const scope = await reader();
  for (const actor of [
    { kind: "PAT", id: "x", permissions: ["khipu.profile.write"] }, { kind: "APP_SESSION", id: "x" },
  ] as Actor[]) {
    await assert.rejects(authorizeAppSession({ scope, actor }, {
      codeChallenge: challengeOf(VERIFIER), deviceName: "P", mode: MODE, signIn: { auth: "off" }, sessionCreatedAt: now(),
    }), PermissionDenied);
    await assert.rejects(
      createToken({ scope, actor }, { signIn: { auth: "off" }, name: "t", permissions: ["khipu.read"] }), PermissionDenied);
  }
});

/* ---------------------------------- the code ------------------------------ */

test("a code lasts 60 seconds", async () => {
  const scope = await reader();
  const kept = await authorize(scope);
  const lapsed = await authorize(scope);
  pass(59);
  assert.ok(await exchange(kept.code));
  pass(1);
  assert.equal(await exchange(lapsed.code), null);
});

test("a wrong verifier gets nothing and spends nothing", async () => {
  const { code } = await authorize(await reader());
  assert.equal(await exchange(code, "b".repeat(43)), null);
  assert.ok(await exchange(code));
});

test("A CODE USED TWICE ENDS THE APP SESSION IT MADE, unless the second holder has no verifier", async () => {
  const scope = await reader();
  const { id, code } = await authorize(scope);
  const tokens = (await exchange(code))!;
  assert.equal(await exchange(code, "b".repeat(43)), null);
  assert.ok(await works(tokens.accessToken), "seeing the code is not holding it");

  assert.equal(await exchange(code), null);
  assert.equal(await works(tokens.accessToken), false);
  assert.equal(await refresh(tokens.refreshToken), null);
  assert.deepEqual((await audit(scope))[0], ["SYSTEM", "endReusedAppSession", `app-session:${id}`]);
});

test("one code exchanged twice at once makes one App Session", async () => {
  const scope = await reader();
  const { code } = await authorize(scope);
  const both = await Promise.all([exchange(code), exchange(code)]);
  assert.equal(both.filter(Boolean).length, 1);
  assert.equal((await scope.store.appSessions.list()).length, 1);
});

/* -------------------------------- the rotation ---------------------------- */

test("A REFRESH WHOSE ANSWER WAS LOST IS RETRIED, hours later, and the unused pair is dead", async () => {
  const scope = await reader();
  const s = await signIn(scope);
  assert.ok(await works(s.accessToken));
  const lost = (await refresh(s.refreshToken))!;
  pass(5 * 3600);
  const got = (await refresh(s.refreshToken))!;
  assert.ok(got, "the retry was refused");
  assert.equal(await works(lost.accessToken), false, "the replaced pair still works");
  assert.ok(await works(got.accessToken));
  assert.deepEqual((await audit(scope)).map((r) => r[1]), ["createAppSession", "authorizeAppSession"],
    "going on being signed in is not news");
});

for (const [how, use] of [
  ["its access token on /api", async (p: { accessToken: string }) => { assert.ok(await works(p.accessToken)); }],
  ["its refresh token", async (p: { refreshToken: string }) => { assert.ok(await refresh(p.refreshToken)); }],
] as const) {
  test(`USING THE NEW PAIR BY ${how.toUpperCase()} SPENDS THE OLD REFRESH TOKEN, and presenting it ends everything`, async () => {
    const scope = await reader();
    const s = await signIn(scope);
    assert.ok(await works(s.accessToken));
    const next = (await refresh(s.refreshToken))!;
    await use(next);

    assert.equal(await refresh(s.refreshToken), null);
    assert.equal(await works(next.accessToken), false);
    assert.equal(await works(s.accessToken), false);
    assert.equal(await refresh(next.refreshToken), null);
    const [row] = await scope.store.appSessions.list();
    assert.equal(row!.endedAt, now(), "the end did not commit");
    const ended = (await audit(scope)).filter((r) => r[1] === "endReusedAppSession");
    assert.deepEqual(ended, [["SYSTEM", "endReusedAppSession", `app-session:${s.id}`]], "once, not once per refusal");
  });
}

test("a refresh token from a replaced pair ends it too: somebody else holds the answer Khipu gave", async () => {
  const s = await signIn(await reader());
  const stolen = (await refresh(s.refreshToken))!;
  const kept = (await refresh(s.refreshToken))!;
  assert.equal(await refresh(stolen.refreshToken), null);
  assert.equal(await works(kept.accessToken), false);
});

test("the access token before the new pair runs out its own 15 minutes: requests may be in flight", async () => {
  const s = await signIn(await reader());
  assert.ok(await works(s.accessToken));
  pass(600);
  const next = (await refresh(s.refreshToken))!;
  assert.ok(await works(next.accessToken));
  pass(299);
  assert.ok(await works(s.accessToken));
  pass(1);
  assert.equal(await works(s.accessToken), false);
  assert.ok(await works(next.accessToken));
});

test("two refreshes at once leave one good pair, never two", async () => {
  const s = await signIn(await reader());
  assert.ok(await works(s.accessToken));
  const pairs = (await Promise.all([refresh(s.refreshToken), refresh(s.refreshToken)])).filter((p) => p !== null);
  assert.equal(pairs.length, 2, "they read as a retry");
  const good = [];
  for (const p of pairs) if (await works(p.accessToken)) good.push(p);
  assert.equal(good.length, 1);
});

test("a refresh token is not a bearer, and an access token does not refresh", async () => {
  const s = await signIn(await reader());
  assert.equal((await call(s.refreshToken)).status, 401);
  assert.equal(await refresh(s.accessToken), null);
});

/* --------------------------------- the limits ----------------------------- */

test("30 DAYS WITHOUT A REFRESH ENDS IT", async () => {
  const kept = await signIn(await reader());
  const lapsed = await signIn(await reader());
  pass(30 * DAY - 1);
  assert.ok(await refresh(kept.refreshToken));
  pass(1);
  assert.equal(await refresh(lapsed.refreshToken), null);
});

test("90 DAYS FROM SIGN-IN ENDS IT, however much it is used, and no token outlives it", async () => {
  const scope = await reader();
  let pair: { accessToken: string; refreshToken: string; expiresIn: number } = await signIn(scope);
  for (let day = 0; day < 80; day += 20) { pass(20 * DAY); pair = (await refresh(pair.refreshToken))!; }
  pass(10 * DAY - 60);
  pair = (await refresh(pair.refreshToken))!;
  assert.equal(pair.expiresIn, 60);
  assert.ok(await works(pair.accessToken));
  pass(60);
  assert.equal(await works(pair.accessToken), false);
  assert.equal(await refresh(pair.refreshToken), null);
});

test("AN ENDED APP SESSION, AN EXPIRED TOKEN AND A STRANGER'S ARE ONE 401", async () => {
  const s = await signIn(await reader());
  pass(900);
  const answers = [];
  for (const token of [s.accessToken, `khipu_app_${"x".repeat(43)}`, "khipu_app_short"]) {
    const r = await call(token);
    answers.push([r.status, r.body]);
  }
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
  assert.equal(answers[0]![0], 401);
  assert.equal((answers[0]![1] as { type: string }).type, "https://khipu.money/problems/unauthenticated");
});

/* ------------------------------ the cutoff and the mode ------------------- */

test("SIGN OUT EVERYWHERE ENDS IT AT EVERY DOOR: the API, the refresh and a code not yet exchanged", async () => {
  const scope = await reader();
  const s = await signIn(scope);
  assert.ok(await works(s.accessToken));
  const { code } = await authorize(scope);
  pass(5);
  await signOutEverywhere(sessionContext(scope));

  assert.equal(await works(s.accessToken), false);
  assert.equal(await refresh(s.refreshToken), null);
  assert.equal(await exchange(code), null);
  const [row] = await scope.store.appSessions.list();
  const { sessionsValidAfter } = (await globalScope().shared.appSessionAuth.byRefreshHash(hashToken(s.refreshToken)))!;
  assert.equal(appSessionLive(row!, { mode: MODE, sessionsValidAfter }), false, "nor is it a signed-in device");
});

test("AN APP SESSION IS AS OLD AS THE WEB SESSION BEHIND IT, so a refresh cannot carry it past the cutoff", async () => {
  const scope = await reader();
  const { code } = await authorize(scope, { sessionCreatedAt: now() - 3600 });
  const tokens = (await exchange(code))!;
  await scope.store.users.endSessions(now() - 1800);
  assert.equal(await works(tokens.accessToken), false);
});

test("IT COUNTS ONLY UNDER THE SIGN-IN MODE IT WAS MADE IN", async () => {
  const scope = await reader();
  const s = await signIn(scope);
  const pending = await authorize(scope);
  const under = (mode: SignInMode) => createAuthenticate({ mode: () => mode })(
    new Request("http://khipu.test/api/token", { headers: { authorization: `Bearer ${s.accessToken}` } }), {} as Route);
  await assert.rejects(under("oidc"));
  assert.equal(await refresh(s.refreshToken, "auth0"), null);
  assert.equal(await exchange(pending.code, VERIFIER, "oidc"), null);
  assert.equal((await under(MODE)).actor.kind, "APP_SESSION");
});

/* ------------------------------------ the rows ----------------------------- */

test("one reader's App Sessions are not another's to see or end", async () => {
  const [mine, theirs] = [await reader(), await reader()];
  const s = await signIn(mine);
  assert.deepEqual(await theirs.store.appSessions.list(), []);
  assert.equal(await theirs.store.appSessions.find(s.id), undefined);
  assert.equal(await theirs.store.appSessions.end(s.id, now()), false);
  assert.ok(await works(s.accessToken));
  assert.equal(await mine.store.appSessions.end(s.id, now()), true);
  assert.equal((await call(s.accessToken)).status, 401, "its next request");
});

test("a use is stamped, and the next sign-in drops what is dead and keeps what is not", async () => {
  const scope = await reader();
  const dead = await signIn(scope);
  await scope.store.appSessions.end(dead.id, now());
  const live = await signIn(scope);
  pass(120);
  assert.ok(await works(live.accessToken));
  assert.equal((await scope.store.appSessions.find(live.id))!.lastUsedAt, now());

  await authorize(scope);
  const { appSessionAuth } = globalScope().shared;
  assert.equal(await appSessionAuth.byRefreshHash(hashToken(dead.refreshToken)), undefined);
  assert.ok(await appSessionAuth.byRefreshHash(hashToken(live.refreshToken)));
  assert.equal((await scope.store.appSessions.list()).length, 2, "the row stays, for the log to name");
});

/* ----------------------------- signed-in devices -------------------------- */

const devices = async (scope: S, mode: SignInMode = MODE) =>
  (await listAppSessions(sessionContext(scope), { mode })).map((d) => d.deviceName);
const named = async (scope: S, deviceName: string) => {
  const { id, code } = await authorize(scope, { deviceName });
  return { id, ...(await exchange(code))! };
};

test("SIGNED-IN DEVICES lists this reader's live App Sessions, with when each signed in and was last used", async () => {
  const scope = await reader();
  await named(await reader(), "Somebody else's");
  const signedIn = now();
  const s = await named(scope, "Phone");
  pass(DAY);
  assert.ok(await refresh(s.refreshToken));
  assert.deepEqual(await listAppSessions(sessionContext(scope), { mode: MODE }),
    [{ id: s.id, deviceName: "Phone", signedInAt: signedIn, lastUsedAt: signedIn + DAY }]);
  assert.deepEqual(await devices(scope, "oidc"), [], "made under another sign-in mode");
});

test("a lapsed App Session, and one the reader's cutoff ended, are not listed", async () => {
  const scope = await reader();
  await named(scope, "Lapsed");
  pass(31 * DAY);
  await named(scope, "Phone");
  assert.deepEqual(await devices(scope), ["Phone"]);
  pass(1);
  await signOutEverywhere(sessionContext(scope));
  assert.deepEqual(await devices(scope), []);
});

test("SIGNING A DEVICE OUT ENDS IT AT ONCE, that device and no other, and the log says who", async () => {
  const scope = await reader();
  const lost = await named(scope, "Lost");
  const kept = await named(scope, "Kept");
  assert.deepEqual(await endAppSession(sessionContext(scope), { id: lost.id }), { ended: true });

  assert.equal((await call(lost.accessToken)).status, 401);
  assert.equal(await refresh(lost.refreshToken), null);
  assert.ok(await works(kept.accessToken));
  assert.deepEqual(await devices(scope), ["Kept"]);
  assert.deepEqual((await audit(scope))[0], ["SESSION", "endAppSession", `app-session:${lost.id}`]);
  assert.deepEqual(await endAppSession(sessionContext(scope), { id: lost.id }), { ended: false });
});

test("nobody signs out another reader's device", async () => {
  const theirs = await reader();
  const s = await named(theirs, "Theirs");
  await assert.rejects(endAppSession(sessionContext(await reader()), { id: s.id }), OperationNotFound);
  assert.ok(await works(s.accessToken));
});

test("LISTING AND ENDING ANOTHER DEVICE ARE THE WEB'S: a phone and a token get 403", async () => {
  const scope = await reader();
  const s = await named(scope, "Phone");
  for (const actor of [
    { kind: "PAT", id: "x", permissions: ["khipu.profile.write", "khipu.profile.read"] },
    { kind: "APP_SESSION", id: s.id },
  ] as Actor[]) {
    await assert.rejects(listAppSessions({ scope, actor }, { mode: MODE }), PermissionDenied);
    await assert.rejects(endAppSession({ scope, actor }, { id: s.id }), PermissionDenied);
  }
});

test("AN APP SESSION ENDS ITSELF through the API, and its next request gets 401", async () => {
  const scope = await reader();
  const s = await named(scope, "Phone");
  const other = await named(scope, "Tablet");

  const preview = await call(s.accessToken, "DELETE", "/api/app-session?dry_run=true");
  assert.equal(preview.status, 200);
  assert.ok(await works(s.accessToken), "a dry run ends nothing");

  const r = await call(s.accessToken, "DELETE", "/api/app-session");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { deleted: { id: s.id } });
  assert.equal((await call(s.accessToken)).status, 401);
  assert.equal(await refresh(s.refreshToken), null);
  assert.ok(await works(other.accessToken), "it reaches no other device");
  assert.deepEqual((await audit(scope))[0], ["APP_SESSION", "endOwnAppSession", `app-session:${s.id}`]);
});

test("ENDING ITSELF IS THE APP'S ALONE: a PAT gets 403", async () => {
  const scope = await reader();
  const pat = await createToken(sessionContext(scope), {
    signIn: { auth: "off" }, name: "t", permissions: ["khipu.profile.write"],
  });
  assert.equal((await call(pat.secret, "DELETE", "/api/app-session")).status, 403);
});
