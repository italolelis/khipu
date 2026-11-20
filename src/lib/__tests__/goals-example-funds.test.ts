import assert from "node:assert/strict";
import { test } from "node:test";
import { EXAMPLE_FUNDS, EXAMPLE_FUND_IDS, foreignInstrument, fundsForClasses, isValidIsin } from "@/lib/goals/example-funds";

test("the ISIN check accepts real ISINs and refuses a wrong digit or shape", () => {
  assert.ok(isValidIsin("US0378331005"));
  assert.ok(isValidIsin("IE00B4L5Y983"));
  assert.ok(!isValidIsin("IE00B4L5Y984"), "a changed check digit");
  assert.ok(!isValidIsin("IE00B4L5Y98"), "too short");
  assert.ok(!isValidIsin("ie00b4l5y983"), "lower case");
  assert.ok(!isValidIsin("1E00B4L5Y983"), "a digit where the country letters go");
});

test("every allowlisted ISIN is well formed, valid, and unique, as is every id", () => {
  for (const f of EXAMPLE_FUNDS) assert.ok(isValidIsin(f.isin), `${f.id}: ${f.isin}`);
  assert.equal(new Set(EXAMPLE_FUNDS.map((f) => f.isin)).size, EXAMPLE_FUNDS.length);
  assert.equal(new Set(EXAMPLE_FUND_IDS).size, EXAMPLE_FUNDS.length);
});

test("the list is broad funds only: both classes covered, none a stock, coin or property", () => {
  assert.ok(fundsForClasses(["shares"]).length >= 2);
  assert.ok(fundsForClasses(["bonds"]).length >= 2);
  assert.equal(fundsForClasses(["cash"]).length, 0, "cash is kept as cash");
  for (const f of EXAMPLE_FUNDS) {
    assert.ok(/UCITS ETF/.test(f.name), f.name);
    assert.ok(!/bitcoin|crypto|property|real estate|reit|leverag|short/i.test(`${f.name} ${f.why}`), f.id);
    assert.ok(f.why.length > 0 && !/best|beat|outperform|will/i.test(f.why), `${f.id} says too much: ${f.why}`);
  }
});

test("a ticker, a ticker on an exchange, an off-list ISIN and a coin are each caught", () => {
  for (const t of [
    "Consider buying $TSLA for growth.", "VWCE.DE is a good one.", "AAPL is steady.",
    "US0378331005 is the one.", "Some bitcoin could help.",
  ]) assert.ok(foreignInstrument(t), t);
});

test("plain prose, the list's own ISINs and known acronyms pass", () => {
  for (const t of [
    "Spare cash earns little; a world fund spreads it across many companies.",
    "IE00B4L5Y983 is one example; a UCITS ETF on MSCI World is another, quoted in EUR.",
    "Your 3% is not enough; the US share is large in such funds.",
  ]) assert.equal(foreignInstrument(t), null, t);
});

// Table-driven; each reject row is tied to ONE rule so a mutation (removing that rule)
// is seen failing on exactly its rows.
const REJECTED: [string, string][] = [
  ["company-shares", "Tesla shares may grow."],
  ["company-shares", "Apple stock is steady."],
  ["company-shares", "You could buy some Microsoft stocks."],
  ["company-shares", "Consider Nvidia equity."],
  ["all-caps", "NVIDIA is a big name."],
  ["all-caps", "The NASDAQ is a market."],
  ["coin", "Cardano could help."],
  ["coin", "Some bitcoins could help."],
  ["coin", "Solana is fast."],
  ["coin", "Dogecoin is a coin."],
  ["lower-ticker", "vwce is a fund."],
  ["lower-isin", "us0378331005 is the one."],
];
for (const [rule, text] of REJECTED) {
  test(`rejected by ${rule}: ${text}`, () => assert.ok(foreignInstrument(text), text));
}

const ACCEPTED = [
  "A fund on MSCI World spreads your money.", "FTSE All-World holds many countries.", "The S&P 500 is an index.",
  "An ETF quoted in EUR.", "MSCI ACWI covers many countries.", "iShares Core MSCI World UCITS ETF is an example.",
  "ishares core msci world ucits etf is an example.", "ie00b4l5y983 is one example.",
  "Shares and bonds behave differently.", "Bonds pay interest.", "World shares are spread widely.",
  "Spare shares are not needed.", "Your shares can move up and down.",
];
for (const text of ACCEPTED) {
  test(`accepted: ${text}`, () => assert.equal(foreignInstrument(text), null, text));
}
