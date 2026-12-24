/* ---------------------------------------------------------------------------
   WORK EXPENSES OVER HTTP (#58), over `src/services/work-expenses.ts`. Nothing here
   decides: what a Work expense is, what is refused (a Property's Claimed
   transaction, money in, no share) and what a proposal counts for are the Service's.
   The wire speaks snake_case and the Operations are the ones the screen calls.
--------------------------------------------------------------------------- */
import {
  confirmWorkExpense as confirmOp, InvalidCursor, listWorkExpenses as listOp, markWorkExpense as markOp,
  rejectWorkExpense as rejectOp, setWorkExpenseUsefulLife as lifeOp, undoWorkExpense as undoOp, type WorkExpenseView,
} from "@/services/work-expenses";
import { proposeWorkExpenses as proposeOp } from "@/services/work-expense-proposals";
import { acceptedJob } from "./jobs";
import { ApiProblem } from "../problem";
import { need, type Handler } from "../handler-types";
import { deleted, writeCall } from "./writes";
import type { components } from "../generated/openapi";

type Wire = components["schemas"]["WorkExpense"];

export const toWire = (w: WorkExpenseView): Wire => ({
  transaction_id: w.transactionId, year: w.year, state: w.state === "proposed" ? "PROPOSED" : w.state === "confirmed" ? "CONFIRMED" : "REJECTED", item_kind: w.itemKind,
  form_line: w.formLine, basis: w.basis, work_share: w.workShare,
  useful_life_years: w.usefulLifeYears, author: w.author, date: w.date, description: w.description,
  counterparty: w.counterparty, amount: w.amount, currency: w.currency,
});

export const listWorkExpenses: Handler<"listWorkExpenses"> = async ({ request, ctx, path, query }) => {
  let out;
  try {
    out = await listOp(need(ctx), { year: path.year, limit: query.limit, cursor: query.cursor, state: query.state === "PROPOSED" ? "proposed" : "confirmed" });
  } catch (e) {
    if (e instanceof InvalidCursor) {
      throw new ApiProblem("invalid-request", `query.cursor ${e.message}`, {
        errors: [{ location: "query.cursor", message: e.message }],
      });
    }
    throw e;
  }
  let next: string | undefined;
  if (out.next) {
    const url = new URL(request.url);
    url.searchParams.set("cursor", out.next);
    next = `${url.pathname}${url.search}`;
  }
  return { status: 200, body: { items: out.rows.map(toWire), ...(next ? { next } : {}), count: out.total } };
};

export const markWorkExpense: Handler<"markWorkExpense"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await markOp(need(ctx), {
    transactionId: path.id, itemKind: body.item_kind, workShare: body.work_share,
  }, w.options);
  return {
    status: 201,
    body: { ...toWire(out), ...w.marker() },
    headers: { location: new URL(request.url).pathname, ...w.headers() },
  };
};

export const undoWorkExpense: Handler<"undoWorkExpense"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await undoOp(need(ctx), { transactionId: path.id }, w.options);
  return deleted(w, path.id, out);
};

export const setWorkExpenseUsefulLife: Handler<"setWorkExpenseUsefulLife"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await lifeOp(need(ctx), { transactionId: path.id, usefulLifeYears: body.useful_life_years }, w.options);
  return { status: 200, body: { ...toWire(out), ...w.marker() }, headers: w.headers() };
};

export const confirmWorkExpense: Handler<"confirmWorkExpense"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await confirmOp(need(ctx), { transactionId: path.id, itemKind: body.item_kind, workShare: body.work_share }, w.options);
  return { status: 200, body: { ...toWire(out), ...w.marker() }, headers: w.headers() };
};

export const rejectWorkExpense: Handler<"rejectWorkExpense"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await rejectOp(need(ctx), { transactionId: path.id }, w.options);
  return { status: 200, body: { ...toWire(out), ...w.marker() }, headers: w.headers() };
};

export const proposeWorkExpenses: Handler<"proposeWorkExpenses"> = async ({ request, ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  return acceptedJob(request, w, await proposeOp(need(ctx), { year: path.year }, w.options));
};
