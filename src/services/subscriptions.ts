/* ---------------------------------------------------------------------------
   SUBSCRIPTIONS, AS A SERVICE (khipu-private#253). Every operation `app/subscriptions/
   actions.ts` used to do itself, plus the reads `(dashboard)/subscriptions/
   page.tsx` made itself, now behind ADR-0009's layer so the screen and `/api`
   reach one body of code and one audit row.

   WHAT MOVED IS BEHAVIOUR-PRESERVING. The validation messages are the ones the
   dialog has always shown; a refusal is thrown (`OperationRefused`), not
   returned, so the wrapper rolls the write back and audits nothing; the row a
   write produced is read from INSIDE the write's transaction, so a dry run
   answers with the row the real call would have made.

   THE FIVE SMALL STATE CHANGES ARE ONE PATCH WITH FIVE NAMES. `setSubscriptionKind`,
   `endSubscription` and `reviveSubscription` are `updateSubscription` with a
   fixed patch, kept as Operations because the screen calls them by those names
   and the audit log is easier to read for it. Over HTTP they are all `PATCH
   /subscriptions/{id}`: a status change is not a different resource.

   PROPOSALS ARE CONFIRMED BY KEY, NEVER BY THE ROW A CLIENT SENDS. The screen
   used to post whole `Candidate` objects back, transaction ids included. Over a
   wire that is a client choosing which charges to claim, so the Service re-runs
   the detector and picks by `key`; a key that is no longer proposed is refused
   (the history moved on, or somebody already confirmed it) instead of trusted.

   LOOKING UP TERMS IS A JOB. A model call with web search takes tens of seconds,
   so it follows the template in `jobs.ts`: refuse what cannot run BEFORE a job is
   claimed (no OpenRouter key, nothing to look up), claim, answer, and report the
   proposals as the job's result. It only PROPOSES: nothing is stored until
   `applyTerms`, which re-checks what it is given (`validateTerms`) rather than
   trusting that it came from the lookup, because over HTTP it need not have.
   The permission is `khipu.subscriptions.write` plus the companion
   `khipu.ai.write`, as for every call that spends the owner's money.

   THE CANCELLATION LETTER IS A READ. It is a template over the stored terms; no
   model is involved and nothing is written, so it needs only `.read`.

   LISTS THAT GROW WITH DATA ARE CURSOR-PAGED (`lib/pagination/cursor.ts`): the
   attached charges of one subscription, and the unattached ones the picker
   offers. Subscriptions themselves and the detected proposals are bounded by
   human effort (the page has always shown them whole), so they are not.
--------------------------------------------------------------------------- */
import { listCategories } from "@/lib/categories";
import { getProfile } from "@/lib/profile";
import { committedOfScope } from "@/lib/planning";
import type { ScopedMonth } from "@/lib/planning/ladder";
import {
  acceptProposal as acceptProposalOf, attachCharge, createSubscription as createRow,
  deleteSubscription as deleteRow, ignoreProposal as ignoreProposalOf, listSubscriptions as listRows,
  proposals as proposalsOf, reattachAll, review, unattachedCharges, updateSubscription as updateRow,
  type Proposal, type Subscription, type SubscriptionInput,
} from "@/lib/subscriptions";
import { CYCLES, type Cycle } from "@/lib/subscriptions/cadence";
import { MAX_NOTICE_DAYS, MAX_TERM_MONTHS } from "@/lib/subscriptions/deadlines";
import { fetchLogo, isFetchableHost, type CachedLogo } from "@/lib/subscriptions/logo";
import { cancellationLetter, type Letter } from "@/lib/subscriptions/letter";
import { getAiConfig, recordCall } from "@/lib/ai/config";
import { researchTerms } from "@/lib/ai/tasks";
import { termsWorthOffering, urlOnProviderDomain, validateTerms, type CheckedTerms } from "@/lib/ai/validate";
import { URL_MAX_CHARS } from "@/lib/input-bounds";
import {
  clampLimit, decodeCursor, encodeCursor, fingerprint, windowOf,
} from "@/lib/pagination/cursor";
import type { UnattachedCharge } from "@/domain/reporting";
import { InvalidCursor } from "@/lib/pagination/cursor";
import { apiKeyOf, guarded } from "./ai";
import { defineJobOperation } from "./jobs";
import {
  defineOperation, OperationNotFound, OperationRefused, PermissionDenied, isFirstParty, type Ctx,
  type Permission,
} from "./operation";

export { InvalidCursor };
export type { Subscription, SubscriptionInput, Proposal, Letter, CheckedTerms };

/* ---------------------------------- rows ---------------------------------- */

/** The wire's id is the same integer the store holds (`Transaction.subscription_id` already is one). */
async function mustFind(ctx: Ctx, id: number): Promise<Subscription> {
  const found = (await listRows(ctx.scope)).find((x) => x.id === id);
  if (!found) throw new OperationNotFound("No such subscription.");
  return found;
}

/** The row as the write left it, read INSIDE the write's transaction. */
async function rowOf(ctx: Ctx, id: number): Promise<Subscription> {
  const found = (await listRows(ctx.scope)).find((x) => x.id === id);
  if (!found) throw new Error(`Subscription ${id} vanished inside its own transaction.`);
  return found;
}

/* ------------------------------- validation -------------------------------- */

export const SUBSCRIPTION_KINDS = ["subscription", "membership", "insurance", "bill", "other"] as const;
/** `ignored` is what a dismissed proposal is stored as; it is not something to set by hand. */
export const SETTABLE_STATUSES = ["trial", "active", "ended"] as const;
export const ROLLOVERS = ["monthly", "term", "none"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validate before writing, and name the field.
 *
 * A form that reports "invalid input" for a cycle it does not recognise has told
 * the reader nothing. These are the values the arithmetic depends on: an unknown
 * cycle silently becomes monthly downstream, which would annualise a yearly
 * premium by twelve.
 */
async function checked(
  ctx: Ctx, input: Partial<SubscriptionInput>, mode: "create" | "patch",
  /** The stored subscription a patch applies to: what it holds is the baseline for what "unchanged" means. */
  existing?: Pick<Subscription, "domain" | "cancelUrl" | "noticeDays" | "minTermMonths">,
): Promise<Partial<SubscriptionInput>> {
  let name = input.name;
  if (mode === "create" || name !== undefined) {
    name = name?.trim();
    if (!name) throw new OperationRefused("A name is needed — it is how you will recognise it in the list.");
  }
  if (input.kind !== undefined && !(SUBSCRIPTION_KINDS as readonly string[]).includes(input.kind)) {
    throw new OperationRefused(`"${input.kind}" is not a type this app knows.`);
  }
  if (input.status !== undefined && !(SETTABLE_STATUSES as readonly string[]).includes(input.status)) {
    throw new OperationRefused(`"${input.status}" is not a status you can set. Use trial, active or ended.`);
  }
  if (input.rollover !== undefined && !(ROLLOVERS as readonly string[]).includes(input.rollover)) {
    throw new OperationRefused(`"${input.rollover}" is not a rollover this app knows.`);
  }
  if (input.cycle && !(input.cycle in CYCLES)) {
    throw new OperationRefused(`"${input.cycle}" is not a billing cycle this app knows.`);
  }
  if (input.currency !== undefined && !/^[A-Z]{3}$/.test(input.currency)) {
    throw new OperationRefused("The currency must be a three-letter code such as EUR.");
  }
  for (const [label, value] of [
    ["amount", input.amount], ["trial amount", input.trialAmount], ["annual price", input.annualPrice],
  ] as const) {
    if (value !== undefined && value !== null && (!Number.isFinite(value) || value < 0)) {
      throw new OperationRefused(`The ${label} must be a positive number — the sign comes from it being a charge.`);
    }
  }
  /* NOTICE AND TERM ARE BOUNDED (`MAX_NOTICE_DAYS`, `MAX_TERM_MONTHS`, argued in
     `deadlines.ts`): an integer column holds a billion, and a billion days is a date
     `toISOString` throws on, in every list of the owner's subscriptions. A value
     sent back unchanged is not re-judged, so a row stored before the bound can still
     have another field edited. */
  if (input.noticeDays !== undefined && (!Number.isInteger(input.noticeDays) || input.noticeDays < 0)) {
    throw new OperationRefused("Notice must be a whole number of days, or zero if there is none.");
  }
  if (input.noticeDays !== undefined && input.noticeDays > MAX_NOTICE_DAYS && input.noticeDays !== existing?.noticeDays) {
    throw new OperationRefused(`Notice is at most ${MAX_NOTICE_DAYS} days.`);
  }
  if (input.minTermMonths !== undefined && input.minTermMonths !== null
    && (!Number.isInteger(input.minTermMonths) || input.minTermMonths < 0)) {
    throw new OperationRefused("The minimum term must be a whole number of months.");
  }
  if (input.minTermMonths != null && input.minTermMonths > MAX_TERM_MONTHS
    && input.minTermMonths !== existing?.minTermMonths) {
    throw new OperationRefused(`The minimum term is at most ${MAX_TERM_MONTHS} months.`);
  }
  for (const [label, value] of [
    ["anchor date", input.anchorOn], ["start date", input.startedOn],
    ["end date", input.endedOn], ["trial end date", input.trialEndsOn],
  ] as const) {
    if (value && !DATE.test(value)) throw new OperationRefused(`The ${label} must be a date, as YYYY-MM-DD.`);
  }
  /* A CANCELLATION LINK IS ONLY OFFERED ON THE PROVIDER'S OWN DOMAIN (docs/roadmap.md,
     and `validateTerms` for the researched path). This generic edit is the other way
     in, and it is reachable by an API token or an agent that is narrower than the
     owner: a link off the provider's site, shown behind the "cancel" button, is a
     phishing page the owner is invited to enter credentials into.

     A LINK CANNOT BE VOUCHED FOR BY A WEBSITE ITS WRITER CHOSE. The first version
     judged it against the `domain` in the same write, and then against the stored
     one; but `domain` is itself a field the same narrow principal writes, so
     `{domain: "evil.example", cancel_url: "https://evil.example/x"}` passed, and so
     did the two writes one after the other. Judging a link against a website needs a
     website somebody other than the link's author decided. The one such party is the
     owner at the keyboard, so a NEW link is set by the SESSION only (and the SYSTEM,
     which is Khipu's own code); a token may still clear one, resend the stored one
     unchanged, or edit anything else. Rejected: "judge only against the stored
     website", which the two-write form defeats; marking the whole Operation
     `sessionOnly`, which ADR-0010 reserves for token management, Auth0 account
     security and credential storage and which would also take every other edit
     away from tokens.

     What the session sets is judged against the website in the same write when it
     carries one: that is the owner's own choice, in a dialog that shows both. And a
     link already stored and sent back unchanged is not re-judged, so an edit of
     another field never fails on a value written before this check existed. A change
     of `domain` re-judges the stored link in `patchRow`, which is where it can say so. */
  if (input.cancelUrl && input.cancelUrl !== existing?.cancelUrl) {
    /* `PermissionDenied`, as every refusal by WHO is asking is (403): a 422 would tell
       the client the link was wrong, and no link a token sends would be right. */
    if (!isFirstParty(ctx.actor)) {
      throw new PermissionDenied(
        "A cancellation link can only be set from the Subscriptions page: it is shown as the provider's own, and a token is not trusted to say which website that is.",
      );
    }
    if (input.cancelUrl.length > URL_MAX_CHARS) {
      throw new OperationRefused(`The cancellation link is at most ${URL_MAX_CHARS} characters.`);
    }
    const site = input.domain !== undefined ? input.domain : existing?.domain ?? null;
    if (!site) {
      throw new OperationRefused("Record the subscription's website first: a cancellation link is only kept when it is on that website.");
    }
    if (!urlOnProviderDomain(input.cancelUrl, site)) {
      throw new OperationRefused(`The cancellation link has to be an https link on ${site}.`);
    }
  }
  /* An id the store would reject with a bare Error is a refusal here, and an id
     that is another user's reads the same as one that does not exist. */
  if (input.categoryId && !(await ctx.scope.store.categories.find(input.categoryId))) {
    throw new OperationRefused("No such category.");
  }
  if (input.accountId && !(await ctx.scope.store.accounts.find(input.accountId))) {
    throw new OperationRefused("No such account.");
  }
  return { ...input, ...(name !== undefined ? { name } : {}) };
}

/* --------------------------------- reads ---------------------------------- */

export type SubscriptionsPage = {
  subscriptions: Subscription[];
  insights: Awaited<ReturnType<typeof review>>;
  /** The next twelve months of subscriptions, memberships and insurance, in `currency`. */
  timeline: ScopedMonth[];
  /** Commitments in that scope with no exchange rate, so in no month of `timeline`. */
  timelineLeftOut: number;
  /** The reporting currency `timeline` is converted into. */
  currency: string;
  categories: Awaited<ReturnType<typeof listCategories>>;
  accounts: Array<{ id: string; name: string; institution: string | null }>;
};

/** Everything the Subscriptions screen shows, in one read. */
export const getSubscriptionsPage = defineOperation({
  name: "getSubscriptionsPage",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<SubscriptionsPage> => {
    const { scope } = ctx;
    /* THE SAME LIST THE COMMITTED LADDER ADDS UP (#118), narrowed to the scope this page names, and
       converted into the reporting currency. It was a separate forecast in each subscription's
       own currency, summed at par. */
    const ahead = await committedOfScope(scope, "subscriptions");
    return {
      subscriptions: await listRows(scope),
      insights: await review(scope),
      timeline: ahead.months,
      timelineLeftOut: ahead.leftOut,
      currency: (await getProfile(scope)).currency,
      categories: await listCategories(scope),
      accounts: (await scope.store.accounts.list()).map((a) => ({
        id: a.id, name: a.name, institution: a.institution ?? null,
      })),
    };
  },
});

/** Every subscription, most expensive per year first. Bounded by what a person signs up to. */
export const getSubscriptions = defineOperation({
  name: "getSubscriptions",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Subscription[]> => listRows(ctx.scope),
});

export const getSubscription = defineOperation({
  name: "getSubscription",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<Subscription> => mustFind(ctx, input.id),
});

export type SubscriptionCharge = {
  id: number; date: string; amount: number; currency: string; description: string; counterparty: string | null;
};
export type ChargePage = { items: SubscriptionCharge[]; next: string | null };

const afterOf = (raw: unknown): { date: string; id: number } | null => {
  const r = raw as { date?: unknown; id?: unknown } | null;
  return r && typeof r === "object" && typeof r.date === "string" && DATE.test(r.date)
    && typeof r.id === "number" && Number.isInteger(r.id) ? { date: r.date, id: r.id } : null;
};

/**
 * The charges attached to one subscription, newest first, by cursor.
 *
 * ONE READ FOR EVERY SUBSCRIPTION IS WHAT THE STORE OFFERS (`Reporting.
 * subscriptionCharges`), so this narrows it in memory rather than inventing a
 * second query; the cursor is the same contract a SQL keyset has, so a client
 * cannot tell, and the day this needs its own query nothing outside changes.
 */
export const getSubscriptionCharges = defineOperation({
  name: "getSubscriptionCharges",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number; limit?: number; cursor?: string }): Promise<ChargePage> => {
    await mustFind(ctx, input.id);
    const limit = clampLimit(input.limit);
    const print = fingerprint({ subscription: input.id });
    const after = input.cursor ? decodeCursor(input.cursor, print, afterOf) : null;
    const all = (await ctx.scope.store.reports.subscriptionCharges())
      .filter((c) => c.subscriptionId === input.id)
      .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1))
      .filter((c) => !after || c.date < after.date || (c.date === after.date && c.id < after.id));
    const { items, next } = windowOf(all.slice(0, limit + 1), limit, (c) => ({ date: c.date, id: c.id }));
    return {
      items: items.map((c) => ({
        id: c.id, date: c.date, amount: c.amount, currency: c.currency,
        description: c.description, counterparty: c.counterparty,
      })),
      next: next ? encodeCursor(next, print) : null,
    };
  },
});

export type UnattachedPage = { items: UnattachedCharge[]; next: string | null };

/** Outflows nothing has claimed, newest first, for the manual attach picker. A keyset, because it grows with every import. */
export const getUnattachedSubscriptionCharges = defineOperation({
  name: "getUnattachedSubscriptionCharges",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { limit?: number; cursor?: string }): Promise<UnattachedPage> => {
    const limit = clampLimit(input.limit);
    const print = fingerprint({ list: "unattached-subscription-charges" });
    const after = input.cursor ? decodeCursor(input.cursor, print, afterOf) : null;
    const rows = await unattachedCharges(ctx.scope, limit + 1, after);
    const { items, next } = windowOf(rows, limit, (c) => ({ date: c.date, id: c.id }));
    return { items, next: next ? encodeCursor(next, print) : null };
  },
});

export type ProposalsView = { active: Proposal[]; ended: Proposal[]; scanned: number };

/** Recurring charges the history shows that are not stored yet. Derived on read, so there is no list to page. */
export const getSubscriptionProposals = defineOperation({
  name: "getSubscriptionProposals",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<ProposalsView> => {
    const { active, ended } = await proposalsOf(ctx.scope);
    // The reader deserves to know what was searched, not just what was found.
    return { active, ended, scanned: (await listRows(ctx.scope)).length };
  },
});

export type SubscriptionTerms = {
  noticeDays: number;
  minTermMonths: number | null;
  cancelAtTermOnly: boolean;
  rollover: string;
  cancelUrl: string | null;
  /** `you` (typed or confirmed) or `assistant` (researched, not yet checked against the contract). */
  source: string;
  note: string | null;
};

const termsOf = (s: Subscription): SubscriptionTerms => ({
  noticeDays: s.noticeDays, minTermMonths: s.minTermMonths, cancelAtTermOnly: s.cancelAtTermOnly,
  rollover: s.rollover, cancelUrl: s.cancelUrl, source: s.termsSource, note: s.termsNote,
});

export const getSubscriptionTerms = defineOperation({
  name: "getSubscriptionTerms",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number }): Promise<SubscriptionTerms> =>
    termsOf(await mustFind(ctx, input.id)),
});

/** A cancellation letter from the stored terms. A template: no model, nothing written. */
export const draftCancellation = defineOperation({
  name: "draftCancellation",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { id: number; language: "en" | "de" }): Promise<Letter> => {
    const sub = await mustFind(ctx, input.id);
    const profile = await getProfile(ctx.scope);
    return cancellationLetter({
      name: sub.name,
      reference: sub.reference,
      providerContact: sub.providerContact,
      senderName: profile.owner,
      amount: sub.effectiveAmount,
      cycle: sub.cycle as Cycle,
      anchorOn: sub.observed?.last ?? sub.anchorOn,
      startedOn: sub.startedOn,
      noticeDays: sub.noticeDays,
      minTermMonths: sub.minTermMonths,
      cancelAtTermOnly: sub.cancelAtTermOnly,
      trialEndsOn: sub.trialEndsOn,
      trialAmount: sub.trialAmount,
      status: sub.status,
    }, input.language);
  },
});

/* --------------------------------- writes --------------------------------- */

export type SubscriptionWritten = { id: number; message: string; subscription: Subscription };

const target = (_in: unknown, out: { id: number }) => `subscription:${out.id}`;

export const createSubscription = defineOperation({
  name: "createSubscription",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target,
  run: async (ctx: Ctx, input: { input: SubscriptionInput }): Promise<SubscriptionWritten> => {
    const values = (await checked(ctx, input.input, "create")) as SubscriptionInput;
    const id = await createRow(ctx.scope, values);
    return { id, message: `${values.name} added.`, subscription: await rowOf(ctx, id) };
  },
});

type Patch = Partial<SubscriptionInput>;
export type SubscriptionUpdated = SubscriptionWritten & { changed: boolean };

async function patchRow(ctx: Ctx, id: number, patch: Patch, message?: string): Promise<SubscriptionUpdated> {
  const existing = await mustFind(ctx, id);
  const values = await checked(ctx, patch, "patch", existing);
  /* A CHANGE OF WEBSITE RE-JUDGES THE LINK THAT WAS KEPT FOR THE OLD ONE. Left alone, a
     link stored on gym.example would sit behind a row whose website is now
     evil.example, which is the state the check exists to make impossible. It is
     cleared rather than refused, so the website can still be corrected, and the reply
     says so.

     THE STORED LINK, WHETHER OR NOT THE PATCH SENDS IT BACK. This first ran only when
     the patch left `cancelUrl` out, so `{domain: <new>, cancel_url: <the stored
     link>}` skipped it: `checked` does not judge a link sent back unchanged, and this
     did not judge one that was sent at all. Only a link that DIFFERS from the stored
     one was judged against the new website, in `checked`, and that is the one case
     skipped here. */
  let cleared = false;
  const keptLink = values.cancelUrl === undefined || values.cancelUrl === existing.cancelUrl;
  if (values.domain !== undefined && values.domain !== existing.domain && keptLink
    && existing.cancelUrl && !urlOnProviderDomain(existing.cancelUrl, values.domain)) {
    values.cancelUrl = null;
    cleared = true;
  }
  const set = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
  /* AN EMPTY PATCH WRITES NOTHING, and `changed: false` keeps it out of the audit log. */
  if (!Object.keys(set).length) {
    return { id, changed: false, message: "", subscription: existing };
  }
  await updateRow(ctx.scope, id, set);
  return {
    id, changed: true,
    message: `${message ?? `${values.name ?? existing.name} saved.`}${cleared
      ? " The cancellation link was removed because it is not on the new website." : ""}`,
    subscription: await rowOf(ctx, id),
  };
}

const updated = {
  permission: "khipu.subscriptions.write" as Permission,
  kind: "write" as const,
  target: (i: { id: number }) => `subscription:${i.id}`,
  changed: (out: SubscriptionUpdated) => out.changed,
};

/** Edit a subscription. A merge patch: absent leaves a field, `null` clears one that may be empty. */
export const updateSubscription = defineOperation<{ id: number; patch: Patch }, SubscriptionUpdated>({
  name: "updateSubscription", ...updated,
  run: (ctx, { id, patch }) => patchRow(ctx, id, patch),
});

/**
 * Change what kind of thing this is.
 *
 * Its own Operation rather than a trip through the edit dialog, because it is the
 * field a reader changes most and the only one detection cannot fill in. Kind
 * decides whether a row sits among the things you could cancel or among the
 * recurring costs you cannot — see `PRIMARY_KINDS` in the view.
 */
export const setSubscriptionKind = defineOperation<{ id: number; kind: string }, SubscriptionUpdated>({
  name: "setSubscriptionKind", ...updated,
  run: (ctx, { id, kind }) => patchRow(
    ctx, id, { kind }, kind === "other" ? "Moved to other recurring costs." : `Filed as ${kind}.`,
  ),
});

/** Mark as cancelled without losing the history. */
export const endSubscription = defineOperation<{ id: number; on: string }, SubscriptionUpdated>({
  name: "endSubscription", ...updated,
  run: (ctx, { id, on }) => patchRow(
    ctx, id, { status: "ended", endedOn: on }, "Marked as ended. Its charges and price history stay.",
  ),
});

export const reviveSubscription = defineOperation<{ id: number }, SubscriptionUpdated>({
  name: "reviveSubscription", ...updated,
  run: (ctx, { id }) => patchRow(ctx, id, { status: "active", endedOn: null }, "Marked as active again."),
});

export type SubscriptionRemoved = { id: number; message: string; releasedCharges: number };

export const deleteSubscription = defineOperation({
  name: "deleteSubscription",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target,
  run: async (ctx: Ctx, input: { id: number }): Promise<SubscriptionRemoved> => {
    const existing = await mustFind(ctx, input.id);
    await deleteRow(ctx.scope, input.id);
    const released = existing.observed?.charges ?? 0;
    return {
      id: input.id, releasedCharges: released,
      // Say what happened to the charges, because deleting a tracker row that
      // silently took bank transactions with it would be unforgivable.
      message: released
        ? `${existing.name} removed. Its ${released} charges are untouched and back in the unassigned pool.`
        : `${existing.name} removed.`,
    };
  },
});

/* ------------------------------- proposals -------------------------------- */

/** The current proposals named by `keys`, or a refusal naming the one that is gone. */
async function pick(ctx: Ctx, keys: string[]) {
  const { active, ended } = await proposalsOf(ctx.scope);
  const byKey = new Map([...active, ...ended].map((c) => [c.key, c]));
  return [...new Set(keys)].map((key) => {
    const found = byKey.get(key);
    if (!found) {
      throw new OperationRefused(
        `"${key}" is not a current proposal. The history may have moved on, or it was already confirmed or dismissed.`,
      );
    }
    return found;
  });
}

export type ProposalsConfirmed = { confirmed: number; charges: number; message: string };

/** Store each proposal as a subscription and claim its charges. */
export const confirmSubscriptionProposals = defineOperation({
  name: "confirmSubscriptionProposals",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target: () => "subscriptions",
  changed: (out: ProposalsConfirmed) => out.confirmed > 0,
  run: async (ctx: Ctx, input: { keys: string[] }): Promise<ProposalsConfirmed> => {
    const candidates = await pick(ctx, input.keys);
    for (const candidate of candidates) await acceptProposalOf(ctx.scope, candidate);
    const charges = candidates.reduce((n, c) => n + c.transactionIds.length, 0);
    return {
      confirmed: candidates.length, charges,
      message: `${candidates.length} added, with ${charges} past charges attached.`,
    };
  },
});

export type ProposalsDismissed = { dismissed: number; message: string };

/** Remember a rejection so the same merchant is never proposed again. */
export const dismissSubscriptionProposals = defineOperation({
  name: "dismissSubscriptionProposals",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target: () => "subscriptions",
  changed: (out: ProposalsDismissed) => out.dismissed > 0,
  run: async (ctx: Ctx, input: { keys: string[] }): Promise<ProposalsDismissed> => {
    const candidates = await pick(ctx, input.keys);
    for (const candidate of candidates) await ignoreProposalOf(ctx.scope, candidate);
    return {
      dismissed: candidates.length,
      message: `${candidates.length} dismissed. They will not be suggested again — undo from the dismissed list.`,
    };
  },
});

export type Rematched = { attached: number; message: string };

/** Pull newly imported charges into the subscriptions they belong to. */
export const rematchSubscriptions = defineOperation({
  name: "rematchSubscriptions",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target: () => "subscriptions",
  changed: (out: Rematched) => out.attached > 0,
  run: async (ctx: Ctx, _input: void): Promise<Rematched> => {
    const { attached } = await reattachAll(ctx.scope);
    return {
      attached,
      message: attached ? `${attached} charges checked against your subscriptions.` : "Nothing new to attach.",
    };
  },
});

/* --------------------------- charges, by hand ----------------------------- */

export type ChargeLinked = { id: number; transactionId: number; message: string };
type LinkInput = { id: number; transactionId: number };

async function mustFindCharge(ctx: Ctx, transactionId: number) {
  const t = await ctx.scope.store.transactions.find(transactionId);
  if (!t) throw new OperationNotFound("No such charge.");
  return t;
}

/** Attach one charge by hand. Locked, so re-running detection cannot undo it. */
export const linkSubscriptionCharge = defineOperation({
  name: "linkSubscriptionCharge",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target: (i: LinkInput) => `subscription:${i.id}`,
  run: async (ctx: Ctx, input: LinkInput): Promise<ChargeLinked> => {
    await mustFind(ctx, input.id);
    const t = await mustFindCharge(ctx, input.transactionId);
    if (t.amount >= 0) throw new OperationRefused("Only money going out can be a subscription's charge.");
    await attachCharge(ctx.scope, input.id, input.transactionId);
    return { ...input, message: "Charge attached. Detection will not move it again." };
  },
});

/**
 * Detach a charge. Still locked: "not this one" is a decision detection must respect.
 *
 * `id` IS OPTIONAL FOR THE PICKER, which knows a charge and not its owner. Given,
 * it must be the subscription the charge is on, so a client cannot detach one
 * subscription's charge by naming another as its parent.
 */
export const unlinkSubscriptionCharge = defineOperation({
  name: "unlinkSubscriptionCharge",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target: (i: { id?: number; transactionId: number }) =>
    i.id === undefined ? `charge:${i.transactionId}` : `subscription:${i.id}`,
  run: async (ctx: Ctx, input: { id?: number; transactionId: number }): Promise<ChargeLinked> => {
    const t = await mustFindCharge(ctx, input.transactionId);
    if (t.subscriptionId === null || (input.id !== undefined && t.subscriptionId !== input.id)) {
      throw new OperationNotFound("That charge is not attached to this subscription.");
    }
    await mustFind(ctx, t.subscriptionId);
    await attachCharge(ctx.scope, null, input.transactionId);
    return {
      id: t.subscriptionId, transactionId: input.transactionId,
      message: "Charge detached. Detection will not re-attach it.",
    };
  },
});

/* ---------------------------------- terms --------------------------------- */

export type TermsInput = {
  noticeDays: number | null;
  minTermMonths: number | null;
  cancelAtTermOnly: boolean | null;
  cancelUrl: string | null;
  /** What the terms are based on. Kept as the note, so a reader can see where they came from. */
  basis: string;
};

export type TermsApplied = {
  id: number; message: string; terms: SubscriptionTerms; dropped: string[];
};

/**
 * Apply a researched set, marked as researched rather than confirmed.
 *
 * RE-CHECKED HERE. The screen only ever offers terms that already passed
 * `validateTerms`, but this Operation is also an API call and a client can send
 * anything; the check that matters for security (a cancellation link that is not
 * on the provider's own domain is a phishing surface) must not depend on who the
 * caller is. Running it twice is harmless: it drops only what is still wrong.
 */
export const applyTerms = defineOperation<{ id: number; terms: TermsInput }, TermsApplied>({
  name: "applyTerms",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target: (i) => `subscription:${i.id}`,
  run: async (ctx, input) => {
    const sub = await mustFind(ctx, input.id);
    const terms = validateTerms({
      provider: sub.name, confidence: "low", ...input.terms, dropped: [],
    }, sub.domain);
    /* A LINK IS THE OWNER'S TO SET (see `checked`): `input.terms` is whatever the caller
       sent, and `sub.domain` is a field a token can write, so for a token the website
       the link was just checked against proves nothing. The rest of the terms stand. */
    if (terms.cancelUrl && !isFirstParty(ctx.actor)) {
      terms.dropped.push("a cancellation link can only be set from the Subscriptions page");
      terms.cancelUrl = null;
    }
    if (!termsWorthOffering(terms)) {
      throw new OperationRefused(
        `Nothing in these terms survived the checks${terms.dropped.length ? `: ${terms.dropped.join("; ")}` : ""}.`,
      );
    }
    await updateRow(ctx.scope, input.id, {
      ...(terms.noticeDays !== null ? { noticeDays: terms.noticeDays } : {}),
      ...(terms.minTermMonths !== null ? { minTermMonths: terms.minTermMonths } : {}),
      ...(terms.cancelAtTermOnly !== null ? { cancelAtTermOnly: terms.cancelAtTermOnly } : {}),
      ...(terms.cancelUrl ? { cancelUrl: terms.cancelUrl } : {}),
      termsSource: "assistant",
      termsNote: terms.basis,
    });
    return {
      id: input.id, dropped: terms.dropped, terms: termsOf(await rowOf(ctx, input.id)),
      message: "Applied, and marked as unconfirmed until you check it — the deadline will say so.",
    };
  },
});

export type TermsConfirmed = { id: number; message: string; terms: SubscriptionTerms };

/** The reader has checked the terms against the contract. */
export const confirmTerms = defineOperation({
  name: "confirmTerms",
  permission: "khipu.subscriptions.write",
  kind: "write",
  target: (i: { id: number }) => `subscription:${i.id}`,
  run: async (ctx: Ctx, input: { id: number }): Promise<TermsConfirmed> => {
    await mustFind(ctx, input.id);
    await updateRow(ctx.scope, input.id, { termsSource: "you" });
    return {
      id: input.id, terms: termsOf(await rowOf(ctx, input.id)),
      message: "Confirmed. The deadline is no longer flagged as unchecked.",
    };
  },
});

/* ------------------------------ looking them up ---------------------------- */

export const TERMS_JOB_KIND = "subscription-terms";

export type FoundTerms = CheckedTerms & { subscriptionId: number; name: string };
export type TermsLookupResult = { found: FoundTerms[]; model: string; costUsd: number; note: string };

async function lookupSubjects(scope: Ctx["scope"], ids: number[]) {
  const wanted = new Set(ids);
  return (await listRows(scope)).filter((x) => wanted.has(x.id));
}

async function lookupWork(scope: Ctx["scope"], ids: number[]) {
  const apiKey = await apiKeyOf(scope);
  const config = await getAiConfig(scope);
  const subs = await lookupSubjects(scope, ids);
  if (!subs.length) throw new OperationRefused("Nothing to look up.");
  const profile = await getProfile(scope);
  const r = await researchTerms({
    apiKey,
    models: config.categoriseModels,
    providers: subs.map((x) => ({
      name: x.name, kind: x.kind, domain: x.domain,
      // The country decides the terms. Without it the model is guessing which
      // jurisdiction's contract it is describing.
      country: profile.residence,
    })),
  });
  await recordCall(scope, "subscription-terms", r, subs.length);

  const found = r.terms.flatMap((t) => {
    const sub = subs.find((x) => x.name.toLowerCase() === t.provider.toLowerCase());
    if (!sub) return [];
    const terms = validateTerms({ ...t, dropped: [] }, sub.domain);
    if (!termsWorthOffering(terms)) return [];
    return [{ ...terms, subscriptionId: sub.id, name: sub.name }];
  });
  const result: TermsLookupResult = {
    found, model: r.model, costUsd: r.costUsd,
    note: found.length
      ? "Nothing has been saved. Terms differ by country and tariff, so check anything you rely on against the contract."
      : "Nothing usable came back. That is the right answer when the terms are not published, or not published for your country.",
  };
  return {
    message: `${found.length} set${found.length === 1 ? "" : "s"} of terms proposed.`,
    result,
  };
}

/**
 * Ask the assistant for providers' cancellation terms, as a job.
 * PROPOSES ONLY: nothing is written until `applyTerms`. See `researchTerms` for
 * why this is a model's job at all, and `validateTerms` for the one check that
 * is about security rather than quality.
 */
export const lookUpTerms = guarded(
  defineJobOperation<{ ids: number[] }>({
    name: "lookUpTerms",
    permission: "khipu.subscriptions.write",
    jobKind: TERMS_JOB_KIND,
    phase: "Looking up cancellation terms…",
    work: (scope, _beat, input) => lookupWork(scope, input.ids),
  }),
  ["khipu.ai.write"],
  async (ctx, input) => {
    await apiKeyOf(ctx.scope);
    if (!(await lookupSubjects(ctx.scope, input.ids)).length) throw new OperationRefused("Nothing to look up.");
  },
);

/* ----------------------------------- logos -------------------------------- */

/** Whether `domain` is a host worth asking for an icon. Pure: no network, no session. */
export const isLogoHost = isFetchableHost;

export type LogoResult =
  | { status: "ok"; logo: NonNullable<CachedLogo> }
  | { status: "disabled" }
  | { status: "none" };

/**
 * A merchant's cached icon, fetched once when absent (khipu-private#258: `/internal/logo`'s
 * own body). The reader's `fetchLogos` preference decides whether ANY outbound
 * request may happen, which is why this is scoped though a logo is not personal
 * data; and an endpoint that fetches an arbitrary host is a server-side request
 * forgery tool, so `isFetchableHost` refuses what is not a public hostname
 * BEFORE the preference is read. Never throws for a missing icon: that is
 * `none`, an image that does not load rather than a page that does not.
 */
export const getLogo = defineOperation({
  name: "getLogo",
  permission: "khipu.subscriptions.read",
  kind: "read",
  run: async (ctx: Ctx, input: { domain: string }): Promise<LogoResult> => {
    if (!isFetchableHost(input.domain)) return { status: "none" };
    if (!(await getProfile(ctx.scope)).preferences.fetchLogos) return { status: "disabled" };
    const logo = await fetchLogo(ctx.scope, input.domain);
    return logo ? { status: "ok", logo } : { status: "none" };
  },
});
