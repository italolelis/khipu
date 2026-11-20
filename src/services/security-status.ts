import type { AccountOverview } from "./account";
import type { MethodKind, SignInMethods } from "./sign-in-methods";

/* ---------------------------------------------------------------------------
   WHAT THE PARTS ADD UP TO: the one line at the top of "Sign-in & security".

   The page listed every sign-in method and every second-step device and never
   said whether the person was safe. Google answers that with one status and its
   reason; NIST SP 800-63B-4 § 4.1.2 names the condition worth reporting, at least
   two separate ways in (docs/research/account-page-research.md § 3). This is that answer.

   A SENTENCE STATING ITS CONDITION, NEVER A SCORE. No primary source defines a
   security score, and "72/100" asks the reader to trust arithmetic they cannot
   see. "Only one way in" tells them what is wrong and what to do.

   COMPUTED HERE, IN CODE, FROM WHAT WAS READ. A list that could not be read is
   "unknown" with its reason: a reassurance built on a failed read is the worst
   thing this line could say (khipu-private#323).

   IT COUNTS KINDS OF SIGN-IN, NOT ROWS. Two passkeys synced through one phone's
   account are not two separate ways in — lose that account and both go — so the
   count is of kinds (passkey, Google, emailed codes, password). It under-counts
   two passkeys on two separate devices, which is the safe direction: the line can
   be too cautious, never too reassuring.

   THE SECOND STEP IS REPORTED ONLY WHERE THERE IS A PASSWORD FOR IT TO GUARD, and
   `showSecondStep` is that same rule for the section below, decided here once.
   The tenant asks for it after a password sign-in (`lib/auth/tenant/desired.ts`).
   Whether a passkey sign-in is asked too is an open question
   (docs/research/account-page-proposal.md); every sentence is worded to stay true either
   way, and someone who has a second step enrolled always sees it.
--------------------------------------------------------------------------- */

export type SecurityStatus = {
  tone: "pos" | "warn" | "unknown";
  text: string;
  /** Whether the "Second step" part of the section means anything for this person. */
  showSecondStep: boolean;
};

const WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six"];
const ways = (n: number): string => `${WORDS[n] ?? String(n)} ways in`;

/** "Every way in is a passkey": the kind, in the singular, for the one-kind warning. */
const A_KIND: Record<MethodKind, string> = {
  passkey: "a passkey", google: "a Google sign-in", "email-code": "an emailed code",
  password: "a password", other: "a sign-in through another service",
};

export function securityStatus(
  methods: SignInMethods,
  account: Pick<AccountOverview, "factors" | "factorsReadable">,
): SecurityStatus {
  const showSecondStep = !methods.readable || methods.hasPassword || account.factors.length > 0;
  const say = (tone: SecurityStatus["tone"], text: string): SecurityStatus => ({ tone, text, showSecondStep });

  if (!methods.readable) {
    return say("unknown", "We could not read how you sign in just now, so we cannot say how well it is protected. Try again in a moment.");
  }
  const rows = methods.methods.length;
  if (rows === 0) return say("unknown", "No way of signing in is listed for you yet.");
  const kinds = [...new Set(methods.methods.map((m) => m.kind))];
  if (rows === 1) return say("warn", "Only one way in. Add a second, so losing it never locks you out.");
  if (kinds.length === 1) {
    return say("warn", `Every way in is ${A_KIND[kinds[0]!]}. Add a different kind too, in case you lose them all at once.`);
  }

  const n = kinds.length;
  if (!methods.hasPassword) return say("pos", `${ways(n)}, and none of them is a password.`);
  if (!account.factorsReadable) {
    return say("unknown", `${ways(n)}. We could not check whether your password asks for a second step.`);
  }
  /* A recovery code is the way back in when the second step is lost, not a second step. */
  const secondSteps = account.factors.filter((f) => f.type !== "recovery-code").length;
  if (secondSteps === 0) return say("warn", `${ways(n)}, but your password has no second step yet.`);
  return say("pos", `${ways(n)}, and your password asks for a second step.`);
}
