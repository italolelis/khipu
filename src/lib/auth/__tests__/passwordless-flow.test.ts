import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyCodeError, cleanCode, confirmCode, requestCode, safeReturnTo, PROBLEM_MESSAGE,
  type CodeClient,
} from "../passwordless-flow";
import { handoffs } from "../handoff";

/* The SDK's passwordless client, stubbed: nothing here reaches Auth0. */
const failing = (error: string, error_description = ""): CodeClient => {
  const boom = async () => { throw Object.assign(new Error(error_description), { error, error_description }); };
  return { start: boom, verify: boom };
};
const working = (): CodeClient & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { calls, start: async (o) => { calls.push(o); }, verify: async (o) => { calls.push(o); } };
};

test("requesting a code asks Auth0 for a CODE, not a link", async () => {
  const c = working();
  assert.deepEqual(await requestCode(c, "a@b.co"), { ok: true });
  assert.deepEqual(c.calls, [{ connection: "email", email: "a@b.co", send: "code" }]);
});

test("a correct code is ok", async () => {
  const c = working();
  assert.deepEqual(await confirmCode(c, "a@b.co", "123456"), { ok: true });
  assert.deepEqual(c.calls, [{ connection: "email", email: "a@b.co", verificationCode: "123456" }]);
});

for (const [name, client, problem] of [
  ["wrong", failing("invalid_grant", "Wrong email or verification code."), "wrong"],
  ["expired", failing("invalid_grant", "The verification code has expired."), "expired"],
  ["rate-limited", failing("too_many_attempts", "Too many requests"), "rate-limited"],
  ["rate-limited by status", failing("429"), "rate-limited"],
  ["unreachable", failing("client_error", "Network error"), "unreachable"],
  ["unknown falls back to wrong", failing("weird"), "wrong"],
] as const) {
  test(`a ${name} code is reported as ${problem}`, async () => {
    assert.deepEqual(await confirmCode(client, "a@b.co", "123456"), { ok: false, problem });
  });
}

test("a rate limit on asking for a code is reported too", async () => {
  assert.deepEqual(await requestCode(failing("too_many_requests"), "a@b.co"),
    { ok: false, problem: "rate-limited" });
});

test("something that is not an error object does not throw", () => {
  assert.equal(classifyCodeError(undefined), "wrong");
  assert.equal(classifyCodeError("x"), "wrong");
});

test("every problem says what to do next, in plain words", () => {
  for (const msg of Object.values(PROBLEM_MESSAGE)) {
    assert.match(msg, /try again|ask for a new|straight away/i);
    assert.doesNotMatch(msg, /invalid_grant|token|OTP|error code|\baccount\b/i);
  }
});

test("a pasted code keeps its digits and drops the rest", () => {
  assert.equal(cleanCode("123 456"), "123456");
  assert.equal(cleanCode(" 12-34-56\n"), "123456");
  assert.equal(cleanCode("1234567890"), "123456");
  assert.equal(cleanCode("abc"), "");
});

test("returnTo is a path on this site and nothing else", () => {
  assert.equal(safeReturnTo("/transactions?x=1"), "/transactions?x=1");
  for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "evil", "", undefined]) {
    assert.equal(safeReturnTo(bad), "/");
  }
});

test("returnTo survives hostile inputs: whatever it returns stays on THIS origin", () => {
  const hostile = [
    "/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/\r\n/evil.example", "/\t\\evil.example",
    "\t//evil.example", " //evil.example", "/ /evil.example", "/\u0000/evil.example", "/\u007f/evil.example",
    "//evil.example", "%2F%2Fevil.example", "/%2F/evil.example", "/%5Cevil.example", "/\\evil.example", "/\\\\evil.example",
    "javascript:alert(1)", "/javascript:alert(1)//", "https://evil", "http://evil.example/", "\\\\evil.example",
    "/%09/evil.example", "/%0a/evil.example", "/%0d/evil.example",
    "/∕evil.example", "/／evil.example", "/⁄evil.example", "/​/evil.example",
  ];
  for (const bad of hostile) {
    const got = safeReturnTo(bad);
    const u = new URL(got, "https://khipu.example.com/login");
    assert.equal(u.origin, "https://khipu.example.com", `${JSON.stringify(bad)} escaped as ${JSON.stringify(got)}`);
    assert.ok(got.startsWith("/") && !got.startsWith("//"), `${JSON.stringify(bad)} -> ${JSON.stringify(got)}`);
  }
  // The ones with a control character, a backslash, a second slash or a leading % are refused outright.
  for (const bad of ["/\t/evil.example", "/\r\n/evil.example", "/\\evil.example", "//evil.example", "/%09/evil.example", "javascript:alert(1)"]) {
    assert.equal(safeReturnTo(bad), "/", JSON.stringify(bad));
  }
});

test("returnTo returns the parsed path, search and hash, not the raw input", () => {
  assert.equal(safeReturnTo("/a/../b?x=1#h"), "/b?x=1#h");
  assert.equal(safeReturnTo("/transactions?page=2"), "/transactions?page=2");
});

test("Google and password hand off through /auth/login; only sign-up asks for the sign-up screen", () => {
  const login = handoffs("login", "/goals");
  const signup = handoffs("signup", "/");
  assert.match(login.google, /^\/auth\/login\?connection=google-oauth2&returnTo=%2Fgoals$/);
  assert.doesNotMatch(login.password, /screen_hint/);
  assert.match(signup.password, /screen_hint=signup/);
  assert.match(signup.password, /connection=Username-Password-Authentication/);
});
