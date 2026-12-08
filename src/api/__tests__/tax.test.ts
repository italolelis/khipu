import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE TAX ENDPOINTS (#46): the pack and its marks on the wire, validated against
   the spec by the harness. What is proved: a country with no forms answers 200
   with `unavailable` in the page's own words; a line carries `figure` and
   `derived`, and an override moves the first and keeps the second; a tick and a
   document note round-trip; a dry run stores nothing; the Permissions hold.
--------------------------------------------------------------------------- */

const { callApi } = await import("./harness");
const { scopeFor } = await import("@/lib/scope");
const { saveProfile } = await import("@/lib/profile");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { OPEN, LAST, CERTIFIED, withTestPack } = await import("@/services/__tests__/tax-test-pack");

withTestPack();

const MERGE = "application/merge-patch+json";
const ALL = ["khipu.tax.read", "khipu.tax.write"];

async function owner(residence: string, permissions: string[] = ALL) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tx-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" },
    name: "agent", permissions: permissions as Parameters<typeof createToken>[1]["permissions"],
  });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

const patch = (path: string, headers: Record<string, string>, body: unknown) =>
  callApi("PATCH", path, { headers, raw: { body: JSON.stringify(body), contentType: MERGE } });

type Fig = { status: string; value?: { amount: number }; reason?: string };
type Line = {
  key: string; figure: Fig; derived: Fig; override?: { amount: number }; provenance: string; entered: boolean; needs_you: boolean;
  fix?: string; figure_from?: { document_key: string; label: string };
  cross_check?: { khipu: Fig; difference?: { amount: number }; matches?: boolean };
};
type Pack = {
  state: string; unavailable?: { why: string; reason: string }; forms: Array<{ key: string; name: string; lines: Line[] }>;
  documents: Array<{ key: string; gathered: boolean; note?: string }>; lines_entered: number;
};

test("A COUNTRY WITH NO FORMS ANSWERS 200 WITH THE PAGE'S OWN REASON, AND NO FORMS", async () => {
  const o = await owner("PT");
  const r = await callApi("GET", `/api/tax/years/${OPEN}`, { headers: o.headers });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body as Pack;
  assert.equal(p.state, "NO_FORMS");
  assert.deepEqual(p.unavailable, { why: "NO_FORMS", reason: "No tax forms for Portugal yet" });
  assert.deepEqual(p.forms, []);
});

test("GERMANY'S FIVE FORMS COME BACK BY NAME; A YEAR NOT BEGUN IS 404", async () => {
  const o = await owner("DE");
  const r = await callApi("GET", `/api/tax/years/${OPEN}`, { headers: o.headers });
  assert.equal(r.status, 200);
  assert.deepEqual((r.body as Pack).forms.map((f) => f.name), ["Anlage KAP", "Anlage KAP-INV", "Anlage SO", "Anlage V", "Anlage N"]);
  const later = await callApi("GET", `/api/tax/years/${OPEN + 1}`, { headers: o.headers });
  assert.equal(later.status, 404);
});

test("AN OVERRIDE MOVES `figure` AND KEEPS KHIPU'S IN `derived`; A TICK AND A NOTE ROUND-TRIP", async () => {
  const o = await owner("ZZ");
  const w = await patch(`/api/tax/years/${OPEN}/lines/a-known`, o.headers, { entered: true, override: 95.5 });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.deepEqual(w.body, { year: OPEN, line_key: "a-known", entered: true, override: 95.5 });

  const d = await patch(`/api/tax/years/${OPEN}/documents/statement`, o.headers, { gathered: true, note: "Blue folder" });
  assert.equal(d.status, 200, JSON.stringify(d.body));

  const p = (await callApi("GET", `/api/tax/years/${OPEN}`, { headers: o.headers })).body as Pack;
  const l = p.forms[0]!.lines.find((x) => x.key === "a-known")!;
  assert.equal(l.figure.value?.amount, 95.5);
  assert.equal(l.derived.value?.amount, 80);
  assert.equal(l.provenance, "OVERRIDE");
  assert.equal(l.entered, true);
  assert.equal(p.lines_entered, 1);
  const withheldLine = p.forms[0]!.lines.find((x) => x.key === "a-withheld")!;
  assert.equal(withheldLine.figure.status, "WITHHELD");
  assert.equal(withheldLine.needs_you, true);
  assert.deepEqual(p.documents.map((x) => [x.key, x.gathered, x.note]), [["statement", true, "Blue folder"]]);

  const cleared = await patch(`/api/tax/years/${OPEN}/lines/a-known`, o.headers, { override: null });
  assert.deepEqual(cleared.body, { year: OPEN, line_key: "a-known", entered: true });
});

test("A DRY RUN STORES NOTHING; AN UNKNOWN LINE IS 404; A YEAR WITH NO PACK IS 422", async () => {
  const o = await owner("ZZ");
  const dry = await patch(`/api/tax/years/${OPEN}/lines/a-known?dry_run=true`, o.headers, { entered: true });
  assert.equal(dry.status, 200);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  const p = (await callApi("GET", `/api/tax/years/${OPEN}`, { headers: o.headers })).body as Pack;
  assert.equal(p.lines_entered, 0);

  assert.equal((await patch(`/api/tax/years/${OPEN}/lines/nope`, o.headers, { entered: true })).status, 404);
  const pt = await owner("PT");
  assert.equal((await patch(`/api/tax/years/${OPEN}/lines/a-known`, pt.headers, { entered: true })).status, 422);
});

test("RESIDENCE IS RECORDED PER YEAR, AND THE YEARS LIST READS IT", async () => {
  const o = await owner("ZZ");
  const put = await callApi("PUT", `/api/tax/years/${OPEN - 1}/residence`, {
    headers: o.headers, json: { country: "PT" },
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body, { year: OPEN - 1, country: "PT", changed_residence: false });
  const y = await callApi("GET", "/api/tax/years", { headers: o.headers });
  assert.equal(y.status, 200, JSON.stringify(y.body));
  const body = y.body as { open_year: number; leading_year?: number; years: Array<{ year: number; state: string }> };
  assert.equal(body.open_year, OPEN);
  assert.equal(body.leading_year, OPEN);
});

test("THE CSV IS THE SAME PACK, IN THE FORM'S ORDER, A WITHHELD LINE WITH ITS REASON AND NO FIGURE", async () => {
  /* US5: a document to hand an advisor. One row per line, forms in declared
     order, the line number and the form's own wording where the year declares
     them, and a withheld line empty where a figure would be, never a 0. */
  const o = await owner("ZZ");
  await callApi("PUT", `/api/tax/years/${LAST}/residence`, { headers: o.headers, json: { country: "ZZ" } });
  const r = await callApi("GET", `/api/tax/years/${LAST}/export`, { headers: o.headers });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const file = r.body as { filename: string; media_type: string; csv: string };
  assert.equal(file.filename, `khipu-tax-${LAST}-zz.csv`);
  assert.equal(file.media_type, "text/csv");
  assert.ok(file.csv.startsWith("\uFEFF"), "a byte order mark, so a spreadsheet reads it as UTF-8");
  const rows = file.csv.slice(1).trimEnd().split("\r\n");
  assert.equal(rows[0], "form,instance,line,official_label,label,figure,provenance,khipu_figure,override,entered,withheld_because,authority,khipu_check");
  assert.equal(rows[1], "Form A,,7,Bekannte Zeile,Known line,120.00,DERIVED,120.00,,no,,§1 Test,");
  assert.equal(rows[2], "Form A,,,,Withheld line,,WITHHELD,,,no,The broker reports no tax.,§2 Test,");
  assert.equal(rows.length, 4, "a-year-end is known in an ended year; b-absent is not a line");

  const pt = await owner("PT");
  assert.equal((await callApi("GET", `/api/tax/years/${OPEN}/export`, { headers: pt.headers })).status, 422);
  const other = await owner("ZZ", ["khipu.portfolio.read"]);
  assert.equal((await callApi("GET", `/api/tax/years/${OPEN}/export`, { headers: other.headers })).status, 403);
});

/* --- #43 certificate lines --- */
test("A CERTIFICATE LINE ON THE WIRE: `figure` asks for the document until entered, and `cross_check` compares Khipu's sum", async () => {
  const o = await owner("ZZ");
  await callApi("PUT", `/api/tax/years/${CERTIFIED}/residence`, { headers: o.headers, json: { country: "ZZ" } });
  const read = async () => {
    const r = await callApi("GET", `/api/tax/years/${CERTIFIED}`, { headers: o.headers });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body as Pack).forms.flatMap((f) => f.lines);
  };
  let l = (await read()).find((x) => x.key === "c-certified")!;
  assert.deepEqual(l.figure, { status: "WITHHELD", reason: "Copy it from the bank's certificate." });
  assert.equal(l.derived.status, "KNOWN", "Khipu's sum is still on the wire, as `derived`");
  assert.equal(l.fix, "Copy it from the bank's certificate");
  assert.deepEqual(l.figure_from, { document_key: "certificate", label: "The bank's certificate" });
  assert.equal(l.cross_check?.khipu.value?.amount, 100);
  assert.equal(l.cross_check?.matches, undefined, "nothing to compare before an entry");

  const put = await patch(`/api/tax/years/${CERTIFIED}/lines/c-certified`, o.headers, { override: 112 });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  l = (await read()).find((x) => x.key === "c-certified")!;
  assert.equal(l.figure.value?.amount, 112);
  assert.equal(l.cross_check?.difference?.amount, 12);
  assert.equal(l.cross_check?.matches, false);

  const unchecked = (await read()).find((x) => x.key === "c-unchecked")!;
  assert.deepEqual(unchecked.cross_check?.khipu, { status: "WITHHELD", reason: "Khipu can't check it: 2 causes." });
});
/* --- end #43 certificate lines --- */

test("CLASSIFICATIONS ARE READ UNDER THE YEAR ASKED FOR: last year's Germany, though Portugal now", async () => {
  const o = await owner("PT");
  await callApi("PUT", `/api/tax/years/${LAST}/residence`, { headers: o.headers, json: { country: "DE" } });
  const now = await callApi("GET", "/api/tax/classifications", { headers: o.headers });
  assert.equal(now.status, 422, JSON.stringify(now.body));
  const then = await callApi("GET", `/api/tax/classifications?year=${LAST}`, { headers: o.headers });
  assert.equal(then.status, 200, JSON.stringify(then.body));
  assert.equal((then.body as { country: { code: string } }).country.code, "DE");
});

test("PERMISSIONS: READ-ONLY CANNOT TICK, AND ANOTHER PERMISSION FAMILY CANNOT READ", async () => {
  const ro = await owner("ZZ", ["khipu.tax.read"]);
  assert.equal((await patch(`/api/tax/years/${OPEN}/lines/a-known`, ro.headers, { entered: true })).status, 403);
  const other = await owner("ZZ", ["khipu.portfolio.read"]);
  assert.equal((await callApi("GET", `/api/tax/years/${OPEN}`, { headers: other.headers })).status, 403);
  const all = await owner("ZZ", ["khipu.read"]);
  assert.equal((await callApi("GET", `/api/tax/years/${OPEN}`, { headers: all.headers })).status, 200);
});

/* --- #61 the year's occupation --- */
test("A YEAR'S OCCUPATION IS OFFERED FROM THE PROFILE, CONFIRMED FOR THE YEAR ALONE, AND KEPT WHEN FILED", async () => {
  const o = await owner("ZZ");
  await saveProfile(o.scope, { occupation: "Software engineer" });
  await callApi("PUT", `/api/tax/years/${LAST}/residence`, { headers: o.headers, json: { country: "ZZ" } });
  const read = async () => (await callApi("GET", `/api/tax/years/${LAST}`, { headers: o.headers })).body as
    { occupation: { confirmed?: string; profile?: string }; filing?: { occupation?: string } };
  assert.deepEqual((await read()).occupation, { profile: "Software engineer" });

  const put = await patch(`/api/tax/years/${LAST}/occupation`, o.headers, { occupation: "Teacher" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body, { year: LAST, occupation: "Teacher" });
  assert.deepEqual((await read()).occupation, { confirmed: "Teacher", profile: "Software engineer" });

  const dry = await callApi("PATCH", `/api/tax/years/${LAST}/occupation?dry_run=true`, {
    headers: o.headers, raw: { body: JSON.stringify({ occupation: "Nurse" }), contentType: MERGE },
  });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal((await read()).occupation.confirmed, "Teacher", "a dry run stores nothing");

  assert.equal((await patch(`/api/tax/years/${LAST}/filing`, o.headers, { filed: true })).status, 200);
  await patch(`/api/tax/years/${LAST}/occupation`, o.headers, { occupation: "Lecturer" });
  const after = await read();
  assert.equal(after.filing?.occupation, "Teacher");
  assert.equal(after.occupation.confirmed, "Lecturer");

  const cleared = await patch(`/api/tax/years/${LAST}/occupation`, o.headers, { occupation: null });
  assert.deepEqual(cleared.body, { year: LAST });
});

test("AN OCCUPATION IS REFUSED WHEN TOO LONG, ON A YEAR NOT BEGUN, AND TO A READ-ONLY TOKEN", async () => {
  const o = await owner("ZZ");
  await callApi("PUT", `/api/tax/years/${LAST}/residence`, { headers: o.headers, json: { country: "ZZ" } });
  assert.equal((await patch(`/api/tax/years/${LAST}/occupation`, o.headers, { occupation: "x".repeat(121) })).status, 400);
  assert.equal((await patch(`/api/tax/years/${OPEN + 1}/occupation`, o.headers, { occupation: "Teacher" })).status, 404);
  const ro = await owner("ZZ", ["khipu.tax.read"]);
  assert.equal((await patch(`/api/tax/years/${LAST}/occupation`, ro.headers, { occupation: "Teacher" })).status, 403);
});
/* --- end #61 --- */
