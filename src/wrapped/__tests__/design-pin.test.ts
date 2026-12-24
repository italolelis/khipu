import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { DESIGN_VERSIONS } from "@/lib/wrapped/designs";

/* ---------------------------------------------------------------------------
   A RELEASED WRAPPED DESIGN NEVER CHANGES (#161, ADR-0042 § 5, proposal decision 12).

   A snapshot freezes the FACTS; the design folder draws them. A 2026 story opened
   in 2030 must look as it did the day it was wrapped, so once a year's design is
   released its folder is pinned here by a SHA-256 over every file in it: the cards,
   the animals, the copy and the styles. Any byte changed, any file added, removed
   or renamed, fails this test.

   THE HASH IS OVER PATH AND BYTES, sorted by path with `/` separators, so it is the
   same on every machine and a rename is a change. Raw bytes, never decoded text: a
   font is binary, and a normalised line ending would be a change the pin missed.

   WHAT THE PIN DOES NOT COVER, ON PURPOSE. The player (`components/wrapped/`),
   the stage's sheet (`wrapped/stage.ts`), the count-up and the shared formatters
   (`lib/format`, `components/ui/money`) are app code every year's story runs on.
   Pinning them would freeze the app around its oldest story: a fix to the
   player's keyboard handling, or to how privacy masks an amount, has to reach
   2026's story as much as 2027's. What makes a year LOOK like itself is in its
   folder, and a design names its colours there, the frame's included
   (`StageColours`), so the pinned bytes are the ones a reader would notice
   changing.

   THE SHARE IMAGE IS NOT A DESIGN FILE (ADR-0042, amended). It was, and it moved to
   `src/wrapped/share/` when each shareable card got an image of its own: nothing
   stores a share image, so changing how one is drawn restates no story. The 2026
   pin moved once, with that change, and the ADR records why.

   A NEW YEAR GETS A NEW FOLDER, `src/wrapped/designs/<year>/`, a line in
   `DESIGN_VERSIONS`, and a pin here when it is released. Re-pinning a released year
   to get a change past this test is the one thing it exists to stop.
--------------------------------------------------------------------------- */

const DESIGNS = join(process.cwd(), "src", "wrapped", "designs");

/** Each released design and the SHA-256 of its folder at release. */
const PINNED: Record<string, string> = {
  /* Re-pinned ONCE, when the share image and its fonts left the folder and nothing
     else in it changed (ADR-0042, amended). It was ae6505c1…8be865 at release. */
  "2026": "c29e5422c7e40b262a8bd24b2440cd0bf4cfd8211dccd9166166ebb2836287c5",
};

type DesignFile = { path: string; bytes: Buffer };

function filesOf(dir: string): DesignFile[] {
  const out: DesignFile[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) walk(p);
      else out.push({ path: relative(dir, p).split(sep).join("/"), bytes: readFileSync(p) });
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Path, a NUL, the length, a NUL, the bytes: no two different folders can feed it the same stream. */
function hashOf(files: DesignFile[]): string {
  const h = createHash("sha256");
  for (const f of files) {
    h.update(f.path); h.update("\0"); h.update(String(f.bytes.length)); h.update("\0"); h.update(f.bytes);
  }
  return h.digest("hex");
}

const changed = (year: string, actual: string) =>
  `The released Wrapped ${year} design has changed (src/wrapped/designs/${year}/ hashes to ${actual}). `
  + `A released design must not change: a ${year} story has to look the same years later as on the day it `
  + `was wrapped (ADR-0042). Undo the change to that folder. A new year gets a new folder, `
  + `src/wrapped/designs/<year>/, and its own line in DESIGN_VERSIONS and in PINNED here.`;

for (const [year, pin] of Object.entries(PINNED)) {
  test(`THE ${year} DESIGN IS PINNED: no file in its folder has changed since release`, () => {
    const actual = hashOf(filesOf(join(DESIGNS, year)));
    assert.equal(actual, pin, changed(year, actual));
  });
}

test("THE PIN SEES EVERY FILE: changing, adding or renaming any one of them changes the hash", () => {
  const files = filesOf(join(DESIGNS, "2026"));
  /* ITS REACH FIRST: the cards, the animals and the frame, not only the index. */
  for (const must of ["index.ts", "cards/money.tsx", "surfaces.ts", "animals/index.ts"]) {
    assert.ok(files.some((f) => f.path === must), `the pin reads ${must}`);
  }
  const base = hashOf(files);
  for (const [i, f] of files.entries()) {
    const edited = files.map((g, j) => (j === i ? { path: g.path, bytes: Buffer.concat([g.bytes, Buffer.from(" ")]) } : g));
    assert.notEqual(hashOf(edited), base, `a byte added to ${f.path} is seen`);
  }
  assert.notEqual(hashOf([...files, { path: "cards/extra.tsx", bytes: Buffer.from("") }]), base, "an added file is seen");
  assert.notEqual(hashOf(files.slice(1)), base, "a removed file is seen");
  const renamed = files.map((g, j) => (j === 0 ? { path: `${g.path}.old`, bytes: g.bytes } : g));
  assert.notEqual(hashOf(renamed), base, "a renamed file is seen");
});

test("EVERY RELEASED DESIGN IS PINNED, AND EVERY PIN IS A RELEASED DESIGN", () => {
  assert.deepEqual(Object.keys(PINNED).sort(), [...DESIGN_VERSIONS].sort(),
    "a design in DESIGN_VERSIONS is released: pin it here; a pin with no design is stale");
});
