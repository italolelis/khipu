import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, heroOf, mockNavigation, pageContract, privacyContract, render, text } from "./render";

mockNavigation("/transactions/review");

const { TransactionsReview } = await import("@/views/TransactionsReview");

/* ---------------------------------------------------------------------------
   Transactions' Review tab (khipu-private#414). The claims are about markup: it leads with
   the queue's count (0 is a number and is said in words), it keeps the page
   contract, and every amount is behind <Money>.
--------------------------------------------------------------------------- */

const cats = [
  { id: "food", name: "Food", bucket: "variable" },
  { id: "pay", name: "Salary", bucket: "income" },
];
const groups = [
  { merchantKey: "lidl", merchant: "Lidl", currency: "EUR", count: 12, first: "2024-01-03", last: "2024-03-09", total: -184.5 },
  { merchantKey: "kiosk", merchant: "Kiosk", currency: "EUR", count: 2, first: "2024-02-01", last: "2024-02-01", total: -6 },
];

test("REVIEW LEADS WITH THE QUEUE'S COUNT, and keeps the page contract", () => {
  const html = render(<TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={14} modelRules={[]} held={[]} aiConnected categories={cats} />);
  pageContract(html, "/transactions/review");
  assert.equal(heroOf(html)?.value, "14");
  assert.match(text(html), /across 2 merchants/);
  assert.match(text(html), /Lidl/);
  assert.match(text(html), /Just these 12/);
  assert.match(text(html), /These and future ones/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("an empty queue says 0, and says nothing to review", () => {
  const html = render(<TransactionsReview groups={[]} groupCount={0} rowCount={0} reviewCount={0} modelRules={[]} held={[]} aiConnected={false} categories={cats} />);
  pageContract(html, "/transactions/review, empty");
  assert.equal(heroOf(html)?.value, "0");
  assert.match(text(html), /Nothing to review/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("PRIVACY: every amount on the Review tab is behind <Money>", (t) =>
  privacyContract(t, "/transactions/review", () =>
    render(<TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={14} modelRules={[]} held={[]} aiConnected categories={cats} />)));

const modelRules = [
  { ruleId: 7, pattern: "bean bar", categoryName: "Coffee", filed: [{ currency: "EUR", count: 3, total: -12 }] },
];

test("MODEL RULES ARE LISTED WITH WHAT THEY FILED, counted in the figure, and keep the page contract", () => {
  const html = render(
    <TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={15}
      modelRules={modelRules} held={[]} aiConnected categories={cats} />);
  pageContract(html, "/transactions/review, model rules");
  assert.equal(heroOf(html)?.value, "15");
  assert.match(text(html), /1 rule written by the model to confirm/);
  assert.match(html, /data-slot="model-rule"/);
  assert.match(text(html), /bean bar/);
  assert.match(text(html), /Confirm/);
  assert.match(text(html), /Delete rule/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("a model Rule alone is work: the queue is empty but the figure is not 0", () => {
  const html = render(
    <TransactionsReview groups={[]} groupCount={0} rowCount={0} reviewCount={1}
      modelRules={modelRules} held={[]} aiConnected categories={cats} />);
  pageContract(html, "/transactions/review, rules only");
  assert.equal(heroOf(html)?.value, "1");
  assert.doesNotMatch(text(html), /Nothing to review/);
});

test("the sort control states what it does before it is pressed", () => {
  const html = render(
    <TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={14}
      modelRules={[]} held={[]} aiConnected categories={cats} />);
  assert.match(text(html), /Sort what's left/);
  assert.match(text(html), /files its matching rows now/);
});

test("PRIVACY: model-rule amounts are behind <Money>", (t) =>
  privacyContract(t, "/transactions/review, model rules", () =>
    render(<TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={15}
      modelRules={modelRules} held={[]} aiConnected categories={cats} />)));

const held = [
  { pattern: "coffee", category: "Coffee", confidence: "high" as const, reason: "Would re-file 2 transactions already categorised, which only the reader may approve." },
];

test("WHAT THE MODEL HELD BACK IS LISTED FOR APPROVAL, WITH WHY", () => {
  const html = render(
    <TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={14}
      modelRules={[]} held={held} aiConnected categories={cats} />);
  pageContract(html, "/transactions/review, held");
  assert.match(html, /data-slot="held-proposal"/);
  assert.match(text(html), /Approve as my rule/);
  assert.match(text(html), /Dismiss/);
  assert.match(text(html), /only the reader may approve/);
  const none = render(
    <TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={14}
      modelRules={[]} held={[]} aiConnected categories={cats} />);
  assert.doesNotMatch(none, /data-slot="held-proposal"/);
});

test("EVERY UP NEXT ENTRY IS A CONTROL THAT JUMPS TO ITS GROUP", () => {
  const html = render(<TransactionsReview groups={groups} groupCount={2} rowCount={14} reviewCount={14} modelRules={[]} held={[]} aiConnected categories={cats} />);
  const picks = html.match(/data-slot="up-next-pick"/g) ?? [];
  assert.equal(picks.length, 1, "the one group that is not current is selectable");
  assert.match(html, /<button[^>]*data-slot="up-next-pick"[^>]*>[\s\S]*?Kiosk/);
});
