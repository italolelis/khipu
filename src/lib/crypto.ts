import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/* ---------------------------------------------------------------------------
   Credential encryption at rest.

   AES-256-GCM with a key held in a 0600 keyfile beside the database.

   Be clear about what this does and does not buy you. It protects against
   casual exposure — copying the .db somewhere, a backup ending up in the wrong
   folder, someone glancing at the table. It does NOT protect against an
   attacker who already has read access to your home directory, because the key
   is sitting next to the data. That is an honest trade for a local single-user
   tool; the alternative (OS keychain, or prompting for a passphrase on every
   run) buys real security at a usability cost that would stop this being used.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   THE `turbopackIgnore` COMMENTS BELOW ARE LOAD-BEARING, and not a warning
   being silenced.

   Turbopack traces which files a route needs at runtime so it can ship them.
   It reads `fs` calls statically, and it cannot resolve this path: the literal
   alone is fine, but `process.env.KHIPU_KEYFILE ?? …` is a branch it cannot
   evaluate, so it gives up and traces THE WHOLE PROJECT — which it then
   reports, obliquely, as "Encountered unexpected file in NFT list" naming
   `next.config.ts`, a file nothing here imports.

   Ignoring is the correct answer rather than a convenient one. A keyfile is
   runtime state that this code CREATES on first use; it is not a build input,
   it must never be bundled, and on a fresh install it does not exist to be
   traced. The bunq session context in `bunq/client.ts` once had the identical
   shape and effect; it is no longer a file at all.
--------------------------------------------------------------------------- */

const KEYFILE = process.env.KHIPU_KEYFILE ?? "./data/.keyfile";

function key(): Buffer {
  // KHIPU_KEY wins when set, so a self-hosted deployment can inject the key as a
  // Docker secret or systemd credential and never write it to disk. Falls back
  // to the local keyfile, which is what happens on a workstation today.
  const env = process.env.KHIPU_KEY?.trim();
  if (env) {
    if (!/^[0-9a-f]{64}$/i.test(env)) throw new Error("KHIPU_KEY must be 64 hex chars (32 bytes)");
    return Buffer.from(env, "hex");
  }
  if (existsSync(/* turbopackIgnore: true */ KEYFILE)) {
    return Buffer.from(readFileSync(/* turbopackIgnore: true */ KEYFILE, "utf8").trim(), "hex");
  }
  const k = randomBytes(32);
  mkdirSync(dirname(/* turbopackIgnore: true */ KEYFILE), { recursive: true });
  writeFileSync(/* turbopackIgnore: true */ KEYFILE, k.toString("hex"), { mode: 0o600 });
  chmodSync(/* turbopackIgnore: true */ KEYFILE, 0o600);
  return k;
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const out = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv.toString("base64"), c.getAuthTag().toString("base64"), out.toString("base64")].join(".");
}

export function decrypt(payload: string): string {
  const [iv, tag, data] = payload.split(".");
  if (!iv || !tag || !data) throw new Error("malformed ciphertext");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}

/**
 * A secret shorter than this shows none of itself. The ends are four characters
 * each, which is a quarter of a 32-character secret and a third or more of anything
 * shorter: for a 12-character password that is two thirds of it, stored in the clear
 * beside the ciphertext (F-b60d7db6df). A long API key still shows its recognisable
 * prefix and tail, which is what the fingerprint is for.
 */
const FINGERPRINT_MIN_REVEAL = 32;

/** Safe to display and to store alongside the ciphertext. */
export function fingerprint(secret: string): string {
  if (secret.length < FINGERPRINT_MIN_REVEAL) return "••••";
  return `${secret.slice(0, 4)}${"•".repeat(6)}${secret.slice(-4)}`;
}
