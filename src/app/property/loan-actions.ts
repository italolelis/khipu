"use server";

import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import * as svc from "@/services/property";
import type {
  InstalmentInput, InstalmentSeriesInput, LoanEventInput, LoanInput, LoanScheduleView,
} from "@/services/property";

/* ---------------------------------------------------------------------------
   Loans and instalments, on the Service layer since khipu-private#255: every action is
   `currentScope()` and one call into `services/property`, the same Operations
   the HTTP API calls.

   Same contract as `actions.ts`: every refusal from the model becomes the
   sentence the reader sees, and there is no `revalidatePath` on purpose — see
   the note there.
--------------------------------------------------------------------------- */

type Result = { ok: true; message: string; id?: number } | { ok: false; message: string };

const fail = (e: unknown): Result => ({
  ok: false,
  message: e instanceof Error ? e.message : "Something went wrong. Nothing was changed.",
});

export async function saveLoan(id: number | null, input: LoanInput): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    if (id === null) {
      const out = await svc.createLoan(ctx, { input });
      return { ok: true, message: out.message, id: out.id };
    }
    const out = await svc.updateLoan(ctx, { id, patch: input });
    return { ok: true, message: out.message, id };
  } catch (e) {
    return fail(e);
  }
}

/** Mark it repaid. The row stays: a repaid mortgage is history, not a mistake. */
export async function markLoanClosed(id: number): Promise<Result> {
  try {
    const out = await svc.closeLoan(sessionContext(await currentScope()), { id });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

export async function removeLoan(id: number): Promise<Result> {
  try {
    const out = await svc.removeLoan(sessionContext(await currentScope()), { id });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

export async function saveLoanEvent(input: LoanEventInput): Promise<Result> {
  try {
    const out = await svc.addLoanEvent(sessionContext(await currentScope()), { input });
    return { ok: true, message: out.message, id: out.id };
  } catch (e) {
    return fail(e);
  }
}

export async function removeLoanEvent(id: number): Promise<Result> {
  try {
    const out = await svc.removeLoanEvent(sessionContext(await currentScope()), { id });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

/**
 * One loan's schedule: years always, and one year's months when asked.
 *
 * A SERVER ACTION RATHER THAN A PROP, because a thirty-year annuity is 360 rows
 * of nine numbers and a page that ships all of them to draw thirty repeats the
 * Cashflow mistake exactly. The reader opens one year; that year is fetched.
 */
export async function fetchLoanSchedule(
  loanId: number, year?: number,
): Promise<LoanScheduleView | { error: string }> {
  try {
    return await svc.getLoanSchedule(sessionContext(await currentScope()), { id: loanId, year });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not build the schedule." };
  }
}

export async function saveInstalment(
  id: number | null, input: InstalmentInput,
): Promise<Result> {
  try {
    const ctx = sessionContext(await currentScope());
    if (id === null) {
      const out = await svc.addInstalment(ctx, { input });
      return { ok: true, message: out.message, id: out.id };
    }
    const out = await svc.updateInstalment(ctx, { id, patch: input });
    return { ok: true, message: out.message, id };
  } catch (e) {
    return fail(e);
  }
}

/** A run of equal instalments, which is how a contract actually reads. */
export async function saveInstalmentSeries(input: InstalmentSeriesInput): Promise<Result> {
  try {
    const out = await svc.addInstalmentSeries(sessionContext(await currentScope()), { input });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

export async function setInstalmentPaid(
  id: number, paidOn: string | null, paidAmount: number | null,
): Promise<Result> {
  try {
    const out = await svc.setInstalmentPaid(sessionContext(await currentScope()), { id, paidOn, paidAmount });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Point an instalment at the bank payment that settled it.
 *
 * SEPARATE FROM `setInstalmentPaid`, which does not take a link and must not
 * start doing so: `markInstalmentPaid` only touches `transactionId` when it is
 * GIVEN, because writing it unconditionally meant correcting an amount silently
 * dropped the link — and that link is what claims the charge, so the payment
 * quietly returned to the spending run rate. Two callers, two intentions.
 *
 * The reader confirms; nothing here links by itself. A wrong link moves real
 * money out of a real run rate.
 */
export async function linkInstalmentPayment(id: number, transactionId: number): Promise<Result> {
  try {
    const out = await svc.linkInstalmentPayment(
      sessionContext(await currentScope()), { id, transactionId },
    );
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}

export async function removeInstalment(id: number): Promise<Result> {
  try {
    const out = await svc.removeInstalment(sessionContext(await currentScope()), { id });
    return { ok: true, message: out.message };
  } catch (e) {
    return fail(e);
  }
}
