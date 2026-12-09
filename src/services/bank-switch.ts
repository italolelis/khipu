import { refusalSentence } from "@/lib/aggregators/switch-conditions";
import { lastApiDay, readSwitch } from "@/lib/sources/bank-switch";
import { institutionLabel } from "@/lib/sources/registry";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

/* ---------------------------------------------------------------------------
   MOVING bunq OFF ITS API ONTO THE BANK CONNECTION, AS A SERVICE (#86, spec #73
   § bunq comparison and switch, ADR-0016's five conditions, ADR-0015).

   THREE OPERATIONS, EACH THE READER'S OWN ACT ON THE BANK'S ROW:

     acceptBankRunningCost  condition 5. Nothing derives "I accept it", so it is
                            recorded: one timestamp on the bank connection's row.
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

/** Condition 5: the reader accepts the running cost. Keeps the first acceptance if repeated. */
export const acceptBankRunningCost = defineOperation<{ sourceId: string }, { sourceId: string; acceptedAt: number }>({
  name: "acceptBankRunningCost",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `connection:${i.sourceId}`,
  run: async (ctx, i) => {
    const bank = await ctx.scope.store.connections.find(i.sourceId, "aggregator");
    if (!bank) throw new OperationNotFound("No such bank connection.");
    const api = await ctx.scope.store.connections.find(i.sourceId, "api");
    if (!api || api.lastDay) throw new OperationRefused("There is no switch to accept the cost for.");
    const acceptedAt = bank.costAcceptedAt ?? Math.floor(Date.now() / 1000);
    if (bank.costAcceptedAt === null) await ctx.scope.store.connections.patch(i.sourceId, { costAcceptedAt: acceptedAt }, "aggregator");
    return { sourceId: i.sourceId, acceptedAt };
  },
});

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
    const refusal = refusalSentence(state.view.conditions);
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

/** The reader says the API key was revoked in the bank's own app: the reminder ends. */
export const confirmBankKeyRevoked = defineOperation<{ sourceId: string }, { sourceId: string }>({
  name: "confirmBankKeyRevoked",
  permission: "khipu.sources.write",
  kind: "write",
  target: (i) => `connection:${i.sourceId}`,
  run: async (ctx, i) => {
    const api = await ctx.scope.store.connections.find(i.sourceId, "api");
    if (!api || !api.lastDay) throw new OperationRefused("There is no retired API route to confirm a key for.");
    if (api.keyRevokedAt === null) {
      await ctx.scope.store.connections.patch(i.sourceId, { keyRevokedAt: Math.floor(Date.now() / 1000) }, "api");
    }
    return { sourceId: i.sourceId };
  },
});
