import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Scope } from "@/lib/scope";
import { authorizeAppSession, exchangeAppCode, type SignInMode } from "@/services/app-sessions";
import { sessionContext } from "@/services/operation";

/** The reader's phone, signed in the way a real one is (ADR-0045). */
export async function phone(scope: Scope, mode: SignInMode = "single-user") {
  const verifier = "v".repeat(43);
  const { id, code } = await authorizeAppSession(sessionContext(scope), {
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"), deviceName: "Phone",
    mode, signIn: { auth: "off" }, sessionCreatedAt: Math.floor(Date.now() / 1000),
  });
  const tokens = await exchangeAppCode({ code, verifier, mode });
  assert.ok(tokens);
  return { id, headers: { authorization: `Bearer ${tokens.accessToken}` } };
}
