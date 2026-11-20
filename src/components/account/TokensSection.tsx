import { TokensCard } from "@/components/account/TokensCard";
import { accessTokens } from "@/app/account/tokens/actions";

/* ---------------------------------------------------------------------------
   The Access tokens card with its own read, as a server component.

   IT EXISTS SO THE ACCOUNT PAGE NEED NOT REACH `app/account/tokens/actions`,
   which is another feature's adapter. A page of a moved feature imports its own
   Service and nothing else that matters (src/services/__tests__/import-graph.ts),
   and the tokens card is not the account's: it belongs to the `tokens` Service.
   Rendering it from a component keeps the two features' boundaries where the
   guard draws them, and keeps the two reads in one `Promise.all` of siblings.
--------------------------------------------------------------------------- */
export async function TokensSection() {
  const { tokens, resources } = await accessTokens();
  return <TokensCard tokens={tokens} resources={resources} />;
}
