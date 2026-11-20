import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

/* ---------------------------------------------------------------------------
   THE BEARER PATH READS THE PROCESS'S SIGN-IN CONFIGURATION ONCE (khipu-private#394 review).

   `auth0Config()` runs for every JWT-shaped bearer that is not a Personal Access
   Token. It used to hand `process.env` to `resolveAuthConfig` explicitly, which is
   the pure test seam and skips the per-process memo — so under OIDC every such
   request re-read both `_FILE` secrets, and a mount that went away turned an
   ordinary 401 into a thrown error. This file is its own process, so the memo
   starts empty and the environment below is the only one it can see.
--------------------------------------------------------------------------- */

const dir = mkdtempSync(join(tmpdir(), "khipu-oidc-secrets-"));
const clientFile = join(dir, "client");
const sessionFile = join(dir, "session");
writeFileSync(clientFile, "client-secret\n");
writeFileSync(sessionFile, "session-secret-with-at-least-32-bytes\n");

Object.assign(process.env, {
  AUTH0_DOMAIN: "", AUTH0_CLIENT_ID: "", AUTH0_CLIENT_SECRET: "",
  OIDC_ISSUER: "https://id.example", OIDC_CLIENT_ID: "khipu",
  OIDC_CLIENT_SECRET: "", OIDC_SESSION_SECRET: "",
  OIDC_CLIENT_SECRET_FILE: clientFile, OIDC_SESSION_SECRET_FILE: sessionFile,
  APP_BASE_URL: "https://app.example",
});

const { resolveAuthConfig } = await import("@/lib/auth/config");
const { auth0Config } = await import("@/api/auth0-token");

test("under OIDC a bearer check neither re-reads the secret files nor throws when they vanish", () => {
  // What the server did at boot (`instrumentation.ts`): resolve once, files present.
  assert.equal(resolveAuthConfig().mode, "oidc");
  rmSync(dir, { recursive: true, force: true });

  assert.equal(auth0Config(), null);
});
