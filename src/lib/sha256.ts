import { createHash } from "node:crypto";

/**
 * SHA-256 of a text's UTF-8 bytes, lowercase hex: what Khipu stores of a secret it must
 * recognise and never read back (a token, a sign-in link, a Consent's state).
 *
 * STORED HASHES EXIST, so the encoding never changes: a different one would end every
 * token at once. IT IMPORTS NOTHING ELSE, because `proxy.ts` runs it on every request.
 */
export const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
