/* ---------------------------------------------------------------------------
   A Reward, as a transaction: coins that arrived without money being spent.

   `GLOSSARY.md` § Reward is the decision — income at market value on the day
   it arrived, which becomes the lot's cost basis, and never a contribution.
   This file is how a stored row SAYS it is one, so that every reader of the
   row agrees.

   THE ROW CARRIES NO MONEY. `amount` is 0, because no cash moved: a reward
   written as a purchase would be a contribution — money the owner put in — and
   a return figure counting it so is wrong in the flattering direction. One
   written as cash income would put euros in an account that received none.
   With amount 0 the performance walk adds the units and no flow, so their
   value arrives as return, which is the decision, with no special case there.

   ITS BASIS IS `quantity × pricePerShare`, and `pricePerShare` is the market
   price on the day it arrived, set by the adapter that saw it arrive. A
   reward with no price for that day is not written at all — the adapter
   refuses it and says so — because a zero basis reads as pure gain for ever.

   AND THE DESCRIPTION'S LEADING WORD IS WHAT MARKS IT, the same arrangement
   as BUY and SELL on a trade and "Dividend" on a payout. A flag would be a
   schema change in two dialects to say what the row already says; the prefix
   is matched here, once, and nowhere else may test for it by hand. A row with
   amount 0 and a price that is NOT a reward — a transfer in, which some
   brokers stamp with the day's price — is exactly what this keeps out of the
   lot ledger: nothing has said what that cost.
--------------------------------------------------------------------------- */

/** The leading word of every reward's description. */
export const REWARD_PREFIX = "REWARD";

/** Does this stored description say the row is a Reward? */
export function isReward(description: string): boolean {
  return new RegExp(`^${REWARD_PREFIX}\\b`).test(description);
}

/**
 * The basis a stored row contributes to its lot, or undefined when it is not a
 * Reward or carries nothing to cost it with. `buildLots` refuses the second
 * case as uncosted, which is the point.
 */
export function rewardBasis(t: {
  description: string; amount: number; quantity: number; pricePerShare: number | null;
}): number | undefined {
  if (t.amount !== 0 || !isReward(t.description)) return undefined;
  if (t.pricePerShare === null || !(t.pricePerShare > 0)) return undefined;
  return t.quantity * t.pricePerShare;
}
