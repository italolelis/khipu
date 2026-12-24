/* ---------------------------------------------------------------------------
   THE HANDLER MAP. ONE KEY PER `operationId` IN api/openapi.yaml.

   `satisfies Handlers` is the whole mechanism: `Handlers` is `{ [K in keyof
   operations]: Handler<K> }`, so deleting a line below, or adding an operation to
   the spec without one, fails `tsc` and `next build` here. An entry for an
   operation the spec lacks fails too (excess property).

   ADDING AN OPERATION, in the order that makes each step's failure obvious:
     1. api/openapi.yaml: the path, method, `operationId` (the Service Operation's
        name), schemas and responses. `npm run api:lint` must stay clean.
     2. `npm run api:types`, and commit src/api/generated/openapi.ts with the spec.
     3. src/api/handlers/<feature>.ts: `export const <operationId>: Handler<"...">`,
        calling the Service with `need(ctx)` and mapping to the wire shape.
     4. One line in the object below. `tsc` fails until it is there.
     4b. A WRITE ALSO: reference `components.parameters.DryRun` and `IdempotencyKey`,
        and build the handler on `writeCall()` in ./writes.ts (dry run, replay and
        their markers), `201` + `Location` via `memberLocation()`, `204` with no
        body, and a merge-patch body as `application/merge-patch+json`.
        src/api/__tests__/account-writes.test.ts is the one to copy.
     5. A test through `callApi` (src/api/__tests__/harness.ts): it hands a
        `Request` to the catch-all and validates the response against the spec.
--------------------------------------------------------------------------- */
import type { Handlers } from "../handler-types";
import {
  acceptCategorySuggestions, acceptRuleProposals, acceptStructureProposals, availableModels, getAiModels,
  createUncategorisedSorting, previewPortfolioSnapshot, previewSnapshot, requestCategorySuggestions, requestRuleSuggestions,
  requestStructureSuggestions, saveAiModels,
} from "./ai";
import { getAdvice, requestAdviceRefresh } from "./advice";
import { getGoalSuggestions, suggestGoals } from "./goal-suggestions";
import { getProfile, updateProfile } from "./profile";
import { createAccount, deleteAccount, getAccount, getAccounts, updateAccount } from "./accounts";
import { dismissJob, getJob, getJobResult, listJobs, requestPriceRefresh } from "./jobs";
import { commitStagedImport, getStagedImport, stageImport } from "./imports";
import { getNetWorth } from "./net-worth";
import { getCashflow, getCashflowMonths, getCashPosition, getSignals } from "./cashflow";
import {
  acceptBudgets, clearBudget, getBudgets, requestBudgetPlan, setBudget, suggestBudgets,
} from "./budgets";
import { createGoal, deleteGoal, getGoals, updateGoal } from "./goals";
// --- khipu-private#284 retirement ---
import {
  createPension, createStateProvision, deletePension, deleteStateProvision, getRetirement, updatePension,
  updateStateProvision,
} from "./retirement";
// --- end khipu-private#284 ---
import {
  clearHoldingMarketValue, getAllocation, getDividendPayments, getDividends, getHoldings, getLots,
  getPerformance, setHoldingMarketValue,
} from "./portfolio";
import {
  clearSecuritySymbol, getBenchmark, getLivePrices, getSecurities, setBenchmark, setSecuritySymbol,
} from "./prices";
import {
  addLiquidation, addTranche, clearEmployerPrice, createEmployer, createGrant, deleteEmployer, deleteGrant,
  getEmployer, getEmployers, getEquityGrant, getEquityGrants, getEquitySummary, getTranches, removeLiquidation,
  removeTranche, requestNewsCheck, setEmployerPrice,
  setNewsWatch, updateEmployer, updateGrant,
} from "./equity";
import { getApiRoot } from "./root";
import {
  createCategory, createCategoryMerge, getCategories, reorderCategories, updateCategory,
} from "./categories";
import {
  createTransaction, createTransactionCategorisation, createTransactionRule, deleteManualTransaction,
  getTransactionSplits,
  listTransactions, replaceTransactionSplits, updateTransaction, getNeedsReview, settleReviewGroup,
} from "./transactions";
import {
  confirmRule, createRule, createRuleApplication, createRulePatternValidation, deleteRule, getRuleDrift, getRules, updateRule,
} from "./rules";
import { createConnectionTest, createSync, disconnectSource, listConnections } from "./sources";
// --- #81 bank application ---
import {
  getBankApplication, getBankApplicationPublicKey, saveBankApplicationId, testBankApplication,
} from "./bank-application";
// --- end #81 ---
// --- #82 bank connections ---
import { disconnectBank, listBankConnections, listBanks } from "./bank-connections";
// --- end #82 ---
import {
  acceptCostProposal, acceptInstalmentSeries, addCost, chooseValuation, createProperty,
  deleteProperty, dismissProposal, getCostProposals, getProperties, getProperty, listCosts,
  listValuations, removeCost, removeValuation, requestValuationResearch, restoreProposal,
  saveValuation, updateCost, updateProperty,
} from "./property";
import {
  addInstalment, addInstalmentSeries, addLoanEvent, clearInstalmentPaid, closeLoan, createLoan,
  getLoan, getLoans, getLoanSchedule, linkInstalmentPayment, listInstalments, removeInstalment,
  removeLoan, removeLoanEvent, setInstalmentPaid, updateInstalment, updateLoan,
} from "./loans";

// --- khipu-private#253 subscriptions ---
import {
  applyTerms, confirmSubscriptionProposals, confirmTerms, createSubscription, deleteSubscription,
  dismissSubscriptionProposals, draftCancellation, getSubscription, getSubscriptionCharges,
  getSubscriptionProposals, getSubscriptions, getSubscriptionTerms, getUnattachedSubscriptionCharges,
  linkSubscriptionCharge, lookUpTerms, rematchSubscriptions, unlinkSubscriptionCharge, updateSubscription,
} from "./subscriptions";
// --- end khipu-private#253 ---
// --- khipu-private#270 token ---
import { describeCaller } from "./token";
// --- end khipu-private#270 ---
// --- #46 tax pack ---
import {
  exportTaxPack, getTaxPack, getTaxYears, setTaxResidence, updateTaxDocument, updateTaxFiling, updateTaxLine,
  updateTaxOccupation, // #61
} from "./tax";
// --- end #46 ---
// --- #47 tax classification ---
import {
  confirmTaxClassifications, getTaxClassifications, proposeTaxClassifications, setTaxClassification,
} from "./tax-classification";
// --- end #47 ---
// --- #58 work expenses ---
import {
  confirmWorkExpense, listWorkExpenses, markWorkExpense, proposeWorkExpenses, rejectWorkExpense, setWorkExpenseUsefulLife,
  undoWorkExpense,
} from "./work-expenses";
// --- end #58 ---
// --- #152 wrapped ---
import { getWrapped, wrapYear } from "./wrapped";
// --- end #152 ---

export const handlers = {
  getApiRoot,
  // --- #81 bank application ---
  getBankApplication,
  getBankApplicationPublicKey,
  saveBankApplicationId,
  testBankApplication,
  // --- end #81 ---
  // --- #82 bank connections ---
  listBanks,
  listBankConnections,
  disconnectBank,
  // --- end #82 ---
  // --- #46 tax pack ---
  getTaxYears,
  getTaxPack,
  exportTaxPack,
  setTaxResidence,
  updateTaxLine,
  updateTaxDocument,
  updateTaxFiling,
  updateTaxOccupation, // #61
  // --- end #46 ---
  // --- #47 tax classification ---
  getTaxClassifications,
  setTaxClassification,
  confirmTaxClassifications,
  proposeTaxClassifications,
  // --- end #47 ---
  // --- #58 work expenses ---
  confirmWorkExpense,
  listWorkExpenses,
  markWorkExpense,
  proposeWorkExpenses,
  rejectWorkExpense,
  setWorkExpenseUsefulLife,
  undoWorkExpense,
  // --- end #58 ---
  getAccounts,
  getAccount,
  createAccount,
  updateAccount,
  deleteAccount,
  stageImport,
  getStagedImport,
  commitStagedImport,
  getCategories,
  createCategory,
  updateCategory,
  reorderCategories,
  createCategoryMerge,
  listJobs,
  getJob,
  getJobResult,
  dismissJob,
  requestPriceRefresh,
  getNetWorth,
  listTransactions,
  updateTransaction,
  createTransaction,
  deleteManualTransaction,
  getTransactionSplits,
  replaceTransactionSplits,
  createTransactionRule,
  createTransactionCategorisation,
  getNeedsReview,
  settleReviewGroup,
  getRules,
  createRule,
  updateRule,
  deleteRule,
  confirmRule,
  createRulePatternValidation,
  createRuleApplication,
  getRuleDrift,
  // --- khipu-private#251 portfolio ---
  getHoldings,
  setHoldingMarketValue,
  clearHoldingMarketValue,
  getAllocation,
  getPerformance,
  getDividends,
  getDividendPayments,
  getLots,
  getSecurities,
  setSecuritySymbol,
  clearSecuritySymbol,
  getBenchmark,
  setBenchmark,
  getLivePrices,
  // --- end khipu-private#251 ---
  listConnections,
  disconnectSource,
  createConnectionTest,
  createSync,
  getProperties,
  createProperty,
  getProperty,
  updateProperty,
  deleteProperty,
  listCosts,
  addCost,
  updateCost,
  removeCost,
  getCostProposals,
  acceptCostProposal,
  dismissProposal,
  restoreProposal,
  acceptInstalmentSeries,
  listValuations,
  saveValuation,
  removeValuation,
  chooseValuation,
  requestValuationResearch,
  // --- khipu-private#250 ai ---
  requestRuleSuggestions,
  requestCategorySuggestions,
  requestStructureSuggestions,
  acceptRuleProposals,
  createUncategorisedSorting,
  acceptCategorySuggestions,
  acceptStructureProposals,
  availableModels,
  getAiModels,
  saveAiModels,
  previewSnapshot,
  previewPortfolioSnapshot,
  // --- end khipu-private#250 ---
  // --- khipu-private#253 subscriptions ---
  getSubscriptions,
  createSubscription,
  getSubscription,
  updateSubscription,
  deleteSubscription,
  getSubscriptionCharges,
  linkSubscriptionCharge,
  unlinkSubscriptionCharge,
  getSubscriptionTerms,
  applyTerms,
  confirmTerms,
  draftCancellation,
  getSubscriptionProposals,
  confirmSubscriptionProposals,
  dismissSubscriptionProposals,
  rematchSubscriptions,
  getUnattachedSubscriptionCharges,
  lookUpTerms,
  // --- end khipu-private#253 ---
  // --- khipu-private#257 advice and profile ---
  requestAdviceRefresh,
  getAdvice,
  suggestGoals,
  getGoalSuggestions,
  getProfile,
  updateProfile,
  // --- end khipu-private#257 ---
  // --- khipu-private#256 equity ---
  getEmployers,
  createEmployer,
  getEmployer,
  updateEmployer,
  deleteEmployer,
  setEmployerPrice,
  clearEmployerPrice,
  setNewsWatch,
  requestNewsCheck,
  getEquityGrants,
  createGrant,
  getEquityGrant,
  updateGrant,
  deleteGrant,
  getTranches,
  addTranche,
  removeTranche,
  addLiquidation,
  removeLiquidation,
  getEquitySummary,
  // --- end khipu-private#256 ---
  // --- khipu-private#252 cashflow, budgets, goals ---
  getCashflowMonths,
  getCashflow,
  getSignals,
  getCashPosition,
  getBudgets,
  setBudget,
  clearBudget,
  suggestBudgets,
  requestBudgetPlan,
  acceptBudgets,
  getGoals,
  createGoal,
  updateGoal,
  deleteGoal,
  // --- end khipu-private#252 ---
  // --- khipu-private#284 retirement ---
  getRetirement, createPension, updatePension, deletePension,
  createStateProvision, updateStateProvision, deleteStateProvision,
  // --- end khipu-private#284 ---
  // --- khipu-private#255 loans ---
  getLoans, createLoan, getLoan, updateLoan, removeLoan, closeLoan, addLoanEvent, removeLoanEvent,
  getLoanSchedule, listInstalments, addInstalment, addInstalmentSeries, updateInstalment,
  removeInstalment, setInstalmentPaid, clearInstalmentPaid, linkInstalmentPayment,
  // --- end khipu-private#255 ---
  // --- khipu-private#270 token ---
  describeCaller,
  // --- end khipu-private#270 ---
  // --- #152 wrapped ---
  getWrapped, wrapYear,
  // --- end #152 ---
} satisfies Handlers;
