/* THE CURATED TOOL LIST (ADR-0012): a short list a model picks well from, not one tool
   per API operation. Adding a tool is one file in this directory plus one line here,
   APPENDED AT THE END: the order is the order clients see (deterministic), and appending
   is what keeps concurrent additions from colliding. */
import type { ToolDefinition } from "../tool.js";
import { getNetWorth } from "./net-worth.js";
import { getCashflow } from "./cashflow.js";
import { getSignals } from "./signals.js";
import { getCashPosition } from "./cash-position.js";
import { searchTransactions } from "./transactions.js";
import { listAccounts } from "./accounts.js";
import { getBudgets } from "./budgets.js";
import { listGoals } from "./goals.js";
import { listSubscriptions } from "./subscriptions.js";
import { categoriseTransaction } from "./categorise-transaction.js";
import { createRule } from "./create-rule.js";
import { getPortfolio } from "./portfolio.js";
import { getPerformance } from "./performance.js";
import { getDividends } from "./dividends.js";
import { listCategories } from "./categories.js";
import { listRules, getRuleDrift } from "./rules.js";
import { listProperties } from "./properties.js";
import { getEquitySummary } from "./equity-summary.js";
import { getJob } from "./job.js";
import { importStatement } from "./import-statement.js";
import { updateTransaction } from "./update-transaction.js";
import { splitTransaction } from "./split-transaction.js";
import { createCategory, updateCategory, mergeCategories } from "./category-writes.js";
import { updateRule, deleteRule, reapplyRules } from "./rule-writes.js";
import { setBudget, clearBudget, createGoal, updateGoal, deleteGoal } from "./plan-writes.js";
import { startSync, refreshPrices, waitForJob } from "./job-tools.js";
import { suggestRules, suggestCategories, acceptRuleSuggestions, acceptCategorySuggestions } from "./ai-tools.js";
// --- khipu-private#270 token ---
import { whoami } from "./whoami.js";
// --- end khipu-private#270 ---
// --- #46 tax pack ---
import { getTaxPack } from "./tax.js";
// --- end #46 ---
// --- #152 wrapped ---
import { getWrapped, wrapYear } from "./wrapped.js";
// --- end #152 ---
// --- #145 subscription writes ---
import { createSubscription, updateSubscription, endSubscription } from "./subscription-writes.js";
// --- end #145 ---

export const TOOLS: ToolDefinition[] = [
  getNetWorth,
  getCashflow, getSignals, getCashPosition, searchTransactions,
  listAccounts, getBudgets, listGoals, listSubscriptions,
  categoriseTransaction, createRule,
  // khipu-private#272: wealth and structure reads
  getPortfolio, getPerformance, getDividends, listCategories, listRules, getRuleDrift,
  listProperties, getEquitySummary, getJob,
  // khipu-private#276: stdio only
  importStatement,
  // khipu-private#274: the rest of the writes
  updateTransaction, splitTransaction, createCategory, updateCategory, mergeCategories,
  updateRule, deleteRule, reapplyRules, setBudget, clearBudget, createGoal, updateGoal, deleteGoal,
  // khipu-private#275: jobs and AI
  startSync, refreshPrices, waitForJob, suggestRules, suggestCategories,
  acceptRuleSuggestions, acceptCategorySuggestions,
  // --- khipu-private#270 token ---
  whoami,
  // --- end khipu-private#270 ---
  // --- #46 tax pack ---
  getTaxPack,
  // --- end #46 ---
  // --- #152 wrapped ---
  getWrapped, wrapYear,
  // --- end #152 ---
  // --- #145 subscription writes ---
  createSubscription, updateSubscription, endSubscription,
  // --- end #145 ---
];
