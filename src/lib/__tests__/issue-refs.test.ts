import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/* ---------------------------------------------------------------------------
   AN ISSUE REFERENCE IS NEVER A VALUE.

   When the repository went public, every `#NNN` in the tree was rewritten to
   `khipu-private#NNN` so it would not link to an unrelated issue in the new
   repository (ADR-0034). The rewrite was a regex, and a CSS colour such as
   `#111` looks exactly like an issue number: the OIDC fallback page shipped
   with its colour `#111` rewritten to `khipu-private#111`, which a browser
   drops silently, so the page rendered in default colours and no test
   noticed. A reference belongs in
   prose; one glued to a CSS property's colon (`color:`), or a whole string
   literal on its own, is that rewrite misfiring.
--------------------------------------------------------------------------- */

test("no issue reference sits where a CSS value or a literal belongs", () => {
  const files = execFileSync("git", ["ls-files", "*.ts", "*.tsx", "*.css", "*.mjs", "*.js"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !f.startsWith("api/vendor/"));
  assert.ok(files.length > 100, `the scan must reach the source tree, found ${files.length} files`);

  const misfires: string[] = [];
  for (const file of files) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (/[a-z-]:khipu-private#\d|["']khipu-private#\d+["']/.test(line)) misfires.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(misfires, []);
});
