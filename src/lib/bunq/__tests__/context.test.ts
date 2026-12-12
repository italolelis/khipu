import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scopeFor, type Scope } from "@/lib/scope";
import { decrypt } from "@/lib/crypto";
import { getCredentials } from "@/lib/sources/credentials";
import { sessionContext } from "@/services/operation";

/* The old file's location was read from this variable. It points at a directory the test owns, so a
   regression that writes the file is seen, and nothing outside the test is touched either way. */
const work = mkdtempSync(join(tmpdir(), "bunq-context-"));
const LEGACY_FILE = join(work, "bunq-context.json");
process.env.BUNQ_CONTEXT = LEGACY_FILE;
// Imported AFTER the line above: the client used to read the variable when it was first evaluated.
const { bunqAdapter } = await import("@/lib/sources/adapters/bunq");
const { connectSource, disconnectSource, testConnection } = await import("@/services/sources");
const { pullSource } = await import("@/lib/sources/run");

/* ---------------------------------------------------------------------------
   THE bunq SESSION CONTEXT BELONGS TO ONE CONNECTION, AND IS SEALED WITH IT.

   It was one plaintext file for the whole process, matched to a key by its first
   four and last four characters. So (a) a stray copy of the data volume held a
   live session and the signing key beside an envelope the same volume could not
   open, and disconnect never removed it (X-a8f4d5de54); (b) any reader's connect
   attempt, junk key included, rewrote it and made every other reader re-register
   an installation against a rate-limited API (X-66be0ecf70); (c) a key sharing
   those eight characters and the length reused the other reader's session without
   bunq ever seeing the key (F-32b5d09d11).

   The bank is a fake that counts what it is asked, because the claim is about what
   leaves the process, not about a field being set.
--------------------------------------------------------------------------- */

type Seen = { path: string; token?: string };
let seen: Seen[] = [];
let installs = 0;
const realFetch = globalThis.fetch;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** A bunq that issues a session token naming the key it was opened with, so reuse across keys is visible. */
function fakeBunq(): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const headers = init?.headers as Record<string, string>;
    seen.push({ path: url.pathname, token: headers["X-Bunq-Client-Authentication"] });
    if (url.pathname === "/v1/installation") return json({ Response: [{ Token: { token: `inst-${++installs}` } }] });
    if (url.pathname === "/v1/device-server") return json({ Response: [{ Id: { id: 1 } }] });
    if (url.pathname === "/v1/session-server") {
      const secret = JSON.parse(String(init?.body)).secret as string;
      return json({ Response: [{ Token: { token: `sess-for-${secret}` } }, { UserPerson: { id: 7 } }] });
    }
    if (url.pathname.endsWith("/monetary-account")) return json({ Response: [] });
    return new Response("{}", { status: 404 });
  };
}

before(() => {
  process.env.APP_BASE_URL = "https://khipu.example.invalid";
  globalThis.fetch = fakeBunq();
});
after(() => {
  globalThis.fetch = realFetch;
  rmSync(work, { recursive: true, force: true });
});

async function reader(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `bunq-${scope.userId}@example.invalid` });
  return scope;
}
const connect = (scope: Scope, apiKey: string) =>
  connectSource(sessionContext(scope), { sourceId: "bunq", credentials: { apiKey } });
const sync = (scope: Scope) => pullSource(scope, "bunq", undefined, async () => {}).catch(() => undefined);
const stored = async (scope: Scope) => (await scope.store.connections.find("bunq"))?.secret ?? null;

test("TWO READERS CONNECTING BUNQ DO NOT RESET EACH OTHER'S INSTALLATION", async () => {
  seen = []; installs = 0;
  const a = await reader();
  const b = await reader();
  await connect(a, "aaaa-reader-a-key-0001");
  assert.equal(installs, 1);

  await connect(b, "bbbb-reader-b-key-0002");   // B's connect, which used to rewrite the one shared file
  await connect(b, "zzzz-junk-key-that-fails");  // and a third key, the attack
  const before = installs;
  seen = [];
  await testConnection(sessionContext(a), { sourceId: "bunq" });
  assert.equal(installs, before, "A's next call found A's own installation and registered nothing");
  assert.ok(!seen.some((s) => s.path === "/v1/installation" || s.path === "/v1/device-server"));
});

test("THE CONTEXT IS STORED IN THE CONNECTION'S AES ENVELOPE AND NOWHERE ELSE ON DISK", async () => {
  const a = await reader();
  await connect(a, "aaaa-reader-a-key-0003");
  const secret = await stored(a);
  assert.ok(secret);
  for (const plain of ["PRIVATE KEY", "inst-", "sess-for-", "aaaa-reader-a-key-0003"]) {
    assert.ok(!secret.includes(plain), `the stored column does not show ${plain}`);
  }
  const opened = decrypt(secret);
  assert.match(opened, /PRIVATE KEY/, "it is inside the envelope, with the credential");
  assert.equal(existsSync(LEGACY_FILE), false, "no plaintext context file was written");
});

test("A SYNC REUSES THE STORED SESSION AND DOES NOT PERSIST ANYTHING NEW WHEN NOTHING CHANGED", async () => {
  const a = await reader();
  await connect(a, "aaaa-reader-a-key-0004");
  const before = installs;
  seen = [];
  await sync(a);
  assert.equal(installs, before);
  assert.ok(!seen.some((s) => s.path === "/v1/session-server"), "the unexpired session was used as it was");
  assert.ok(seen.some((s) => s.path.endsWith("/monetary-account")));
});

test("DISCONNECTING DELETES THE CONTEXT WITH THE CONNECTION", async () => {
  const a = await reader();
  await connect(a, "aaaa-reader-a-key-0005");
  assert.ok(await stored(a));
  await disconnectSource(sessionContext(a), { sourceId: "bunq" });
  assert.equal(await stored(a), null);
  assert.equal(await getCredentials(a, "bunq"), null);
});

test("A SESSION IS NEVER REUSED ACROSS CONNECTIONS, WHATEVER THE KEYS LOOK LIKE", async () => {
  seen = [];
  const a = await reader();
  const b = await reader();
  // The same first four, the same last four and the same length: the old fingerprint's collision.
  await connect(a, "abcd-victim-middle-wxyz");
  await connect(b, "abcd-attack-middle-wxyz");
  seen = [];
  await sync(b);
  const tokens = seen.map((s) => s.token).filter(Boolean);
  assert.ok(tokens.length > 0);
  assert.ok(tokens.every((t) => t !== "sess-for-abcd-victim-middle-wxyz"), "B never presented A's session");
  assert.ok(tokens.every((t) => t === "sess-for-abcd-attack-middle-wxyz"));
});

test("THE CONTEXT NEVER REACHES THE BROWSER", async () => {
  const a = await reader();
  await connect(a, "aaaa-reader-a-key-0006");
  const shown = JSON.stringify(await a.store.connections.list());
  assert.ok(!/PRIVATE KEY|inst-|sess-for-/.test(shown));
  assert.ok(!bunqAdapter.credentialFields!.some((f) => /session|context/i.test(f.key)),
    "and a form cannot write one: connectSource only reads the declared fields");
});

test("A SYNC THAT WAS RUNNING WHEN THE READER RECONNECTED CANNOT WRITE THE OLD KEY BACK", async () => {
  const a = await reader();
  await connect(a, "aaaa-reader-a-key-0007");
  const started = (await getCredentials(a, "bunq"))!;
  const { sessionSink } = await import("@/lib/sources/credentials");
  const old = sessionSink(a, "bunq", started);

  await connect(a, "aaaa-reader-a-key-0008");   // the reader pastes a new key while the sync is in flight
  await old.save('{"sessionToken":"from-the-old-key"}');

  const now = (await getCredentials(a, "bunq"))!;
  assert.equal(now.apiKey, "aaaa-reader-a-key-0008", "the new key survived");
  assert.ok(!(now._session ?? "").includes("from-the-old-key"), "and the old key's session did not replace its own");
});
