/* The sign-in configuration is tested at its public resolver: an operator gets
   one mode or a named omission, without starting an SDK or opening a database. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAuthConfig } from "../config";

test("Auth0 keeps its three-variable opt-in; otherwise sign-in is single-user", () => {
  assert.deepEqual(resolveAuthConfig({}), { mode: "single-user" });
  assert.deepEqual(resolveAuthConfig({ APP_BASE_URL: "https://app.example" }), { mode: "single-user" });
  assert.deepEqual(resolveAuthConfig({ AUTH0_DOMAIN: "tenant.example" }), { mode: "single-user" });
  assert.deepEqual(resolveAuthConfig({
    AUTH0_DOMAIN: "tenant.example", AUTH0_CLIENT_ID: "client", AUTH0_CLIENT_SECRET: "secret",
  }), { mode: "auth0" });
});

test("a partial Auth0 web-app configuration refuses startup instead of opening single-user mode (F-53147c6660)", () => {
  const domain = { AUTH0_DOMAIN: "tenant.example" }, id = { AUTH0_CLIENT_ID: "client" }, secret = { AUTH0_CLIENT_SECRET: "secret" };
  assert.throws(() => resolveAuthConfig({ ...domain, ...id }), /Incomplete Auth0 configuration: missing AUTH0_CLIENT_SECRET/);
  assert.throws(() => resolveAuthConfig({ ...domain, ...secret }), /missing AUTH0_CLIENT_ID/);
  assert.throws(() => resolveAuthConfig({ ...id, ...secret }), /missing AUTH0_DOMAIN/);
  assert.throws(() => resolveAuthConfig(id), /missing AUTH0_DOMAIN, AUTH0_CLIENT_SECRET/);
  assert.throws(() => resolveAuthConfig(secret), /missing AUTH0_DOMAIN, AUTH0_CLIENT_ID/);
  // The domain alone is what the tenant scripts read, so it is not an opt-in; the web app's own
  // credentials are what say sign-in was intended. Blank values are how the preview switches Auth0 off.
  assert.deepEqual(resolveAuthConfig(domain), { mode: "single-user" });
  assert.deepEqual(resolveAuthConfig({ AUTH0_DOMAIN: "", AUTH0_CLIENT_ID: " ", AUTH0_CLIENT_SECRET: "" }), { mode: "single-user" });
});

const oidc = {
  OIDC_ISSUER: "https://id.example", OIDC_CLIENT_ID: "khipu", OIDC_CLIENT_SECRET: "client-secret",
  OIDC_SESSION_SECRET: "session-secret-with-at-least-32-bytes", APP_BASE_URL: "https://app.example",
};

test("a complete OIDC block selects the configured sign-in provider", () => {
  assert.deepEqual(resolveAuthConfig({ ...oidc, OIDC_LOGOUT_URL: "https://id.example/logout" }), {
    mode: "oidc", issuer: "https://id.example", clientId: "khipu", clientSecret: "client-secret",
    sessionSecret: "session-secret-with-at-least-32-bytes", appBaseUrl: "https://app.example", logoutUrl: "https://id.example/logout",
  });
});

test("partially configured OIDC refuses startup and names every missing variable", () => {
  for (const name of Object.keys(oidc)) {
    assert.throws(() => resolveAuthConfig({ ...oidc, [name]: "" }), new RegExp(name));
  }
  for (const name of ["OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_SESSION_SECRET", "OIDC_LOGOUT_URL"]) {
    assert.throws(() => resolveAuthConfig({ [name]: "set" }), /OIDC_ISSUER/);
  }
});

test("Auth0 and any OIDC configuration refuse to choose a provider silently", () => {
  const auth0 = { AUTH0_DOMAIN: "tenant.example", AUTH0_CLIENT_ID: "client", AUTH0_CLIENT_SECRET: "secret" };
  for (const block of [oidc, { OIDC_LOGOUT_URL: "https://id.example/logout" }]) {
    assert.throws(() => resolveAuthConfig({ ...auth0, ...block }), /Auth0.*OIDC/);
  }
});

test("secret files win over environment secrets and their contents are trimmed", () => {
  const config = resolveAuthConfig({
    ...oidc, OIDC_CLIENT_SECRET_FILE: "/client", OIDC_SESSION_SECRET_FILE: "/session",
  }, path => path === "/client" ? " file-client\r\n" : " file-session-with-at-least-32-bytes\n");
  assert.equal(config.mode, "oidc");
  if (config.mode !== "oidc") return;
  assert.equal(config.clientSecret, "file-client");
  assert.equal(config.sessionSecret, "file-session-with-at-least-32-bytes");
});

test("an empty or unreadable secret mount refuses startup without exposing secrets", () => {
  for (const name of ["OIDC_CLIENT_SECRET", "OIDC_SESSION_SECRET"]) {
    for (const read of [() => " \n", () => { throw new Error("sensitive file contents"); }]) {
      assert.throws(() => resolveAuthConfig({ ...oidc, [`${name}_FILE`]: "/secret" }, read), error => {
        assert.match(String(error), new RegExp(`${name}_FILE`));
        assert.doesNotMatch(String(error), /sensitive file contents|client-secret|session-secret/);
        return true;
      });
    }
  }
});

test("file-only OIDC configuration works, but a lone secret path is incomplete", () => {
  const env = { ...oidc, OIDC_CLIENT_SECRET: undefined, OIDC_SESSION_SECRET: undefined,
    OIDC_CLIENT_SECRET_FILE: "/client", OIDC_SESSION_SECRET_FILE: "/session" };
  assert.equal(resolveAuthConfig(env, () => "secret-with-at-least-thirty-two-bytes").mode, "oidc");
  for (const name of ["OIDC_CLIENT_SECRET_FILE", "OIDC_SESSION_SECRET_FILE"]) {
    assert.throws(() => resolveAuthConfig({ [name]: "/secret" }), /OIDC_ISSUER/);
  }
});

test("blank OIDC values are unset and non-secret configuration is trimmed", () => {
  assert.deepEqual(resolveAuthConfig({ OIDC_ISSUER: " ", OIDC_CLIENT_SECRET_FILE: "" }), { mode: "single-user" });
  const config = resolveAuthConfig({ ...oidc, OIDC_ISSUER: " https://id.example ",
    OIDC_CLIENT_ID: " khipu ", APP_BASE_URL: " https://app.example ", OIDC_LOGOUT_URL: " " });
  assert.deepEqual(config, { mode: "oidc", issuer: "https://id.example", clientId: "khipu",
    clientSecret: "client-secret", sessionSecret: "session-secret-with-at-least-32-bytes", appBaseUrl: "https://app.example", logoutUrl: undefined });
});

test("OIDC session secrets require 32 UTF-8 bytes, including file mounts", () => {
  for (const value of ["short", "a".repeat(31), "é".repeat(15)]) {
    assert.throws(() => resolveAuthConfig({ ...oidc, OIDC_SESSION_SECRET: value }), /OIDC_SESSION_SECRET.*32 bytes/);
    assert.throws(() => resolveAuthConfig({ ...oidc, OIDC_SESSION_SECRET_FILE: "/session" }, () => value), /OIDC_SESSION_SECRET_FILE.*32 bytes/);
  }
  assert.equal(resolveAuthConfig({ ...oidc, OIDC_SESSION_SECRET: "é".repeat(16) }).mode, "oidc");
});

test("default configuration is fixed for the process while explicit environments stay pure", () => {
  const previous = process.env.OIDC_ISSUER;
  const first = resolveAuthConfig();
  try {
    process.env.OIDC_ISSUER = "https://incomplete.example";
    assert.strictEqual(resolveAuthConfig(), first);
    assert.throws(() => resolveAuthConfig({ OIDC_ISSUER: process.env.OIDC_ISSUER }), /missing/);
  } finally {
    if (previous === undefined) delete process.env.OIDC_ISSUER;
    else process.env.OIDC_ISSUER = previous;
  }
});

test("server registration refuses incomplete and contradictory providers before requests", async () => {
  const { spawnSync } = await import("node:child_process");
  for (const block of [
    { OIDC_ISSUER: "https://id.example" },
    { ...oidc, AUTH0_DOMAIN: "tenant.example", AUTH0_CLIENT_ID: "client", AUTH0_CLIENT_SECRET: "secret" },
  ]) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("OIDC_") && !name.startsWith("AUTH0_")));
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      'const { register } = await import("./src/instrumentation.ts"); await register();'], {
      env: { ...env, ...block, NODE_ENV: process.env.NODE_ENV, NEXT_RUNTIME: "nodejs" }, encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, "AUTH0_DOMAIN" in block ? /both configured/ : /missing OIDC_CLIENT_ID/);
  }
});

/* A URL THAT CANNOT WORK FAILS AT BOOT, NAMED (khipu-private#394 story 28), not as a 502 at the first sign-in.
   Plain HTTP is refused off this machine: the session cookie is `__Host-`, which a browser keeps
   only when Secure, so an http:// APP_BASE_URL is a sign-in that loops forever; an http:// issuer
   is a protocol openid-client will not speak. Loopback stays allowed for a local provider. */
test("an OIDC URL that cannot work refuses startup and names its variable", () => {
  for (const name of ["OIDC_ISSUER", "APP_BASE_URL", "OIDC_LOGOUT_URL"]) {
    assert.throws(() => resolveAuthConfig({ ...oidc, [name]: "not a url" }), new RegExp(name));
  }
  for (const name of ["OIDC_ISSUER", "APP_BASE_URL"]) {
    assert.throws(() => resolveAuthConfig({ ...oidc, [name]: "http://remote.example" }), new RegExp(`${name}.*https`));
    assert.equal(resolveAuthConfig({ ...oidc, [name]: "http://localhost:3000" }).mode, "oidc");
    assert.equal(resolveAuthConfig({ ...oidc, [name]: "http://127.0.0.1:3000" }).mode, "oidc");
  }
});
