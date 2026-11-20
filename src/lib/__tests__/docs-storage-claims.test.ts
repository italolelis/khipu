import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/* ---------------------------------------------------------------------------
   The documents that make a PRIVACY claim must not outlive the architecture.

   ADR-0004 § Consequences predicted that "everything is in one SQLite file",
   "to move an installation, copy this folder" and a threat model with no
   network database would each become wrong at cutover, "in the direction of
   over-claiming privacy". A claim that is quietly false is worse than one never
   made, and no other check reads prose — so these read it.
--------------------------------------------------------------------------- */

const read = (path: string) => readFileSync(path, "utf8");

test("THE README NO LONGER SAYS EVERYTHING IS ONE LOCAL FILE", () => {
  assert.doesNotMatch(read("README.md"), /Everything is in one SQLite file/i);
  // The README says only "your own database"; which database, and why there
  // are two, moved to the deployment guide when the README was cut for a
  // first-time reader. The claim is checked where it is now made.
  const deploy = read("docs/self-hosting/deploy.md");
  assert.match(deploy, /DATABASE_ADAPTER/);
  assert.match(deploy, /adr\/0004-/);
});

test("data/README SCOPES 'COPY THE FOLDER' TO SQLITE AND NAMES WHAT MOVES POSTGRES", () => {
  const doc = read("data/README.md");
  assert.doesNotMatch(doc, /To move an installation, copy this whole folder/);
  assert.match(doc, /SQLite\*\* installation/);
  assert.match(doc, /pg_dump/);
});

test("THE THREAT MODEL NAMES THE DATABASE SERVER AND WHAT THE MOVE DID NOT CHANGE", () => {
  const doc = read("docs/self-hosting/encryption.md");
  assert.match(doc, /database server is a component/i);
  assert.match(doc, /key still sits beside the app/i);
  assert.match(doc, /TLS/);
});

test("THE SNAPSHOT PATH IS WHERE AN OPERATOR LOOKS, AND NAMES ITS VERIFIER", () => {
  const doc = read("docs/self-hosting/backups.md");
  assert.match(doc, /## Snapshot and restore/);
  assert.match(doc, /pg_dump/);
  assert.match(doc, /pg_restore/);
  assert.match(doc, /npm run verify:snapshot/);
});
