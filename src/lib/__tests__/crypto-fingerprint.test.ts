import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint } from "@/lib/crypto";

/* ---------------------------------------------------------------------------
   THE FINGERPRINT IS STORED IN THE CLEAR BESIDE THE CIPHERTEXT AND SHOWN IN
   SETTINGS. It used to keep the first four and last four characters of anything
   over eight, so a twelve-character secret lost two thirds of itself to a reader
   of the dump (F-b60d7db6df). What it reveals now is a fixed small number, and
   only for secrets long enough that the rest is still a real secret.
--------------------------------------------------------------------------- */

const shownOf = (secret: string) => [...fingerprint(secret)].filter((ch) => ch !== "•" && secret.includes(ch)).length;

test("A SHORT SECRET REVEALS NOTHING OF ITSELF", () => {
  for (const len of [1, 8, 9, 12, 16, 20, 24]) {
    const secret = "k7Qz9mXpL2vB4nR8sT1wY6cD".slice(0, len);
    const fp = fingerprint(secret);
    assert.ok(!fp.includes(secret.slice(0, 2)) || len > 24, `${len}: ${fp}`);
    assert.ok(!fp.includes(secret.slice(-2)) || len > 24, `${len}: ${fp}`);
  }
});

test("A LONG KEY REVEALS A SMALL FIXED NUMBER OF CHARACTERS, THE SAME AT ANY LENGTH", () => {
  const secret = "sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789";
  const fp = fingerprint(secret);
  assert.ok(fp.startsWith("sk-o"), fp);
  assert.ok(fp.endsWith("6789"), fp);
  assert.equal(fingerprint(secret + "extra").length, fp.length, "the mask does not grow with the secret");
  assert.ok(shownOf(secret) <= 8);
});

test("THE FINGERPRINT NEVER CONTAINS MORE THAN A QUARTER OF A SECRET", () => {
  for (let len = 1; len <= 80; len++) {
    const secret = Array.from({ length: len }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join("");
    const fp = fingerprint(secret);
    const revealed = fp.replace(/•/g, "");
    assert.ok(revealed.length <= Math.floor(len / 4), `${len}: ${revealed.length} shown`);
  }
});
