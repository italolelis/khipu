import { refusalSentence } from "@/lib/aggregators/switch-conditions";
import { lastApiDay, readSwitch } from "@/lib/sources/bank-switch";
import { institutionLabel } from "@/lib/sources/registry";
import { encrypt } from "@/lib/crypto";
import { getCredentials } from "@/lib/sources/credentials";
import type { Scope } from "@/lib/scope";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

/* ---------------------------------------------------------------------------
   MOVING bunq OFF ITS API ONTO THE BANK CONNECTION, AS A SERVICE (#86, spec #73
   § bunq comparison and switch, ADR-0016's five conditions, ADR-0015).

   TWO OPERATIONS, EACH THE READER'S OWN ACT ON THE BANK'S ROW:

     switchBankToConnection the switch. REFUSED NAMING EACH FAILING CONDITION, and the
                            conditions are read here, in the Operation, from the
                            stores: what the screen showed is not evidence, and a
                            client that said "all five hold" is not asked.
     confirmBankKeyRevoked  the reminder's end. Only the reader can know the key is
                            gone from the bank's own app, so only they can say so.

   WHAT THE SWITCH DOES, in one transaction (it is one `defineOperation`):

     · sets `last_day` on the API row to the switch day. THE DAY IS WHOLE, as every
       span is (ADR-0015): the API Route keeps up to and including it, and the
       Aggregator owns the day after onward. A row booked later on the switch day by
       the bank is not imported by either, which is the price ADR-0015 names for never
       comparing rows across Routes;
     · that is the whole of "retire": the row, its rows and its history stay, and the
       Route never fetches again because `isComparing` and `syncRoute` read the last
       day. It is a state of the Route's span, never a fifth Connection state;
     · stops comparing, with nothing further to write: comparing was "both rows, the
       API not retired", so retiring ends it. The comparison lines stay: they are
       the evidence the switch rested on;
     · starts the reminder, which is derived from the same row (retired and not
       marked done), so it cannot be forgotten by a write that failed to happen.

   REVOKING THE KEY WIPES IT. When the reader confirms the key is revoked at the bank, the retired API row's
   sealed secret is dropped (`sealedWithoutKey`): a key that can make payments should not sit in the database.

   THE COMPARISON LINES STAY, AND NOTHING WRITES TO THEM AFTER THE SWITCH. `route_comparisons` is the evidence
   of why the switch was allowed, so it is kept and not pruned; `compareBank` runs only while a Source is comparing
   (`isComparing`), and a retired Route is not. The table says so (`schema.ts`).

   THE SWITCH DAY IS TODAY, and may be given: no earlier than the last day the API
   Route delivered a row for, because an API row on a day the Aggregator is then free
   to fill is the double count the spans exist to prevent, and no later than today.
   The screen never sends one; a test does, because the clock is not injectable.

   NOT ON THE HTTP API (`UI_ONLY`, `operation-parity.test.ts`): an irreversible
   change of how a bank reaches Khipu, made after reading five conditions on the
   screen and followed by an act in another application.
--------------------------------------------------------------------------- */

const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export type SwitchOutcome = {
  sourceId: string;
  /** The last day the API Route owns. The Aggregator owns the day after. */
  lastDay: string;
  message: string;
};

/** The switch. Refused naming each failing condition; see the header for what it does. */
export const switchBankToConnection = defineOperation<{ sourceId: string; day?: string }, SwitchOutcome>({
  name: "switchBankToConnection",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `connection:${i.sourceId}`,
  run: async (ctx, i) => {
    const state = await readSwitch(ctx.scope, i.sourceId);
    if (!state) throw new OperationNotFound("This bank has no second route to switch to.");
    if (state.view.phase === "retired") throw new OperationRefused("The API route is already retired.");
    /* THE CONDITIONS ARE READ HERE, from the stores. */
    const refusal = refusalSentence(state.view.conditions, institutionLabel(i.sourceId));
    if (refusal) throw new OperationRefused(refusal);

    const today = isoDay(Date.now());
    const day = i.day ?? today;
    if (!DAY_SHAPE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
      throw new OperationRefused("The switch day must be a date, YYYY-MM-DD.");
    }
    if (day > today) throw new OperationRefused("The switch day cannot be in the future.");
    const last = await lastApiDay(ctx.scope, i.sourceId);
    if (last !== null && day < last) {
      throw new OperationRefused(`The API route delivered rows up to ${last}, so the switch day cannot be earlier than that.`);
    }

    await ctx.scope.store.connections.patch(i.sourceId, { lastDay: day }, "api");
    const name = institutionLabel(i.sourceId);
    return {
      sourceId: i.sourceId, lastDay: day,
      message: `${name} now syncs through the bank connection from ${day} on. Its API route is retired and keeps what it imported. Revoke its key in the ${name} app.`,
    };
  },
});

/**
 * WHAT THE RETIRED API ROW HOLDS ONCE ITS KEY IS REVOKED: NO KEY. A key that can make payments, revoked or not,
 * should not sit in the database for ever, and nothing fetches through the row again. The ciphertext is replaced,
 * not just cleared, only to keep the one thing that is not a secret and is still read: "Other IBANs you own",
 * which `readerOwnIbans` feeds every bank connection pull (story 32). Anything else in the envelope is dropped.
 * An envelope that will not open is wiped whole.
 */
async function sealedWithoutKey(scope: Scope, sourceId: string): Promise<{ secret: string | null; fingerprint: null }> {
  let keep = "";
  try { keep = (await getCredentials(scope, sourceId))?.ownIbans?.trim() ?? ""; } catch { /* unreadable: wiped whole */ }
  return { secret: keep ? encrypt(JSON.stringify({ ownIbans: keep })) : null, fingerprint: null };
}

/** The reader says the API key was revoked in the bank's own app: the reminder ends, and the sealed key goes. */
export const confirmBankKeyRevoked = defineOperation<{ sourceId: string }, { sourceId: string }>({
  name: "confirmBankKeyRevoked",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `connection:${i.sourceId}`,
  run: async (ctx, i) => {
    const api = await ctx.scope.store.connections.find(i.sourceId, "api");
    if (!api || !api.lastDay) throw new OperationRefused("There is no retired API route to confirm a key for.");
    if (api.keyRevokedAt === null) {
      await ctx.scope.store.connections.patch(i.sourceId, {
        keyRevokedAt: Math.floor(Date.now() / 1000), ...(await sealedWithoutKey(ctx.scope, i.sourceId)),
      }, "api");
    }
    return { sourceId: i.sourceId };
  },
});
