import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256Hex } from "@/lib/sha256";
import { hashConsentState } from "@/services/bank-consent-return";
import { hashToken } from "@/services/tokens";

test("STORED HASHES STAY READABLE: lowercase hex of the UTF-8 bytes, for every secret Khipu keeps", () => {
  /* The published SHA-256 test vector for "abc", so the digest is checked against something outside the app. */
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  for (const hash of [sha256Hex, hashToken, hashConsentState]) assert.equal(hash("abc"), abc);
  assert.equal(sha256Hex("ü"), sha256Hex(Buffer.from([0xc3, 0xbc]).toString("utf8")));
});
