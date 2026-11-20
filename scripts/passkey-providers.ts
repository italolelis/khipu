/* ---------------------------------------------------------------------------
   npm run passkeys:update — refresh the list that names each passkey's app (khipu-private#328).

   Fetches `aaguid.json` from the community list
   (https://github.com/passkeydeveloper/passkey-authenticator-aaguids), checks it,
   and writes it over `src/lib/auth/passkey-providers.json` EXACTLY AS FETCHED, so
   the diff a refresh produces is the diff upstream made and nothing else. Read the
   diff before committing it: a new name is a string every reader with that app
   will see.

     npm run passkeys:update            fetch, check, write
     npm run passkeys:update -- --check check the committed copy only; writes nothing

   IT REFUSES, AND KEEPS THE COMMITTED COPY, when upstream does not answer, answers
   with something that is not JSON, or answers with a list `checkProviders` refuses
   — above all an EMPTY one, which is how upstream says it will retire. Writing that
   would quietly turn every named passkey back into "Passkey". Each refusal says
   which of those it was, because "not a list" for an HTTP 404 sends the reader
   looking in the wrong place.

   The rules themselves live beside the lookup (`src/lib/auth/passkey-providers.ts`)
   so this script and the unit suite apply the same ones.
--------------------------------------------------------------------------- */
import { readFileSync, writeFileSync } from "node:fs";
import { checkProviders } from "@/lib/auth/passkey-providers";

const SOURCE =
  "https://raw.githubusercontent.com/passkeydeveloper/passkey-authenticator-aaguids/main/aaguid.json";
const TARGET = new URL("../src/lib/auth/passkey-providers.json", import.meta.url);

function refuse(what: string, why: string): never {
  console.error(`Refusing ${what}, and keeping the committed copy: ${why}`);
  process.exit(1);
}

const checkOnly = process.argv.includes("--check");
const what = checkOnly ? "the committed list" : SOURCE;

let body: string;
if (checkOnly) {
  body = readFileSync(TARGET, "utf8");
} else {
  const res = await fetch(SOURCE).catch((e: unknown) => refuse(what, `it could not be reached (${String(e)})`));
  if (!res.ok) refuse(what, `upstream answered ${res.status} ${res.statusText}`);
  body = await res.text();
}

let parsed: unknown;
try { parsed = JSON.parse(body); } catch { refuse(what, "it is not valid JSON"); }

const problems = checkProviders(parsed);
if (problems.length) refuse(what, `\n  ${problems.join("\n  ")}`);

const count = Object.keys(parsed as object).length;
if (checkOnly) {
  console.log(`The committed list is sound: ${count} apps.`);
} else {
  writeFileSync(TARGET, body);
  console.log(`Wrote ${count} apps to src/lib/auth/passkey-providers.json. Read the diff before committing it.`);
}
