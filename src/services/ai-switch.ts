import type { Scope } from "@/lib/scope";
import { getProfile } from "@/lib/profile";
import { OperationRefused } from "./operation";

/* ---------------------------------------------------------------------------
   THE AI MASTER SWITCH, CHECKED IN ONE PLACE. Settings promises that with "AI
   analysis" off "nothing leaves this machine", and the promise is about every flow
   that sends the reader's text to the model provider, not the ones that remembered
   to ask. Each of those flows obtains the OpenRouter key first, so the key helpers
   (`apiKeyOf` in ai.ts and equity.ts, the property valuation job) call this before
   they read it: a flow with no key has nothing to send with.

   It is a file of its own, not a function in ai.ts, because property.ts and
   equity.ts need it too and ai.ts is where the other flows meet.
   `ai-switch.test.ts` walks the source for any reader of the key that skips it.
--------------------------------------------------------------------------- */

export const AI_OFF_MESSAGE = "AI analysis is switched off in your preferences.";

/** Refuses, with a sentence the reader can act on, when the master switch is off. */
export async function assertAiEnabled(scope: Scope): Promise<void> {
  if (!(await getProfile(scope)).preferences.aiEnabled) throw new OperationRefused(AI_OFF_MESSAGE);
}
