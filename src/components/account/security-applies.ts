import type { AccountSignIn } from "@/components/account/AccountSections";
import type { AccountOverview } from "@/services/account";

/**
 * Whether Khipu itself holds the credentials, which is the only case the Security
 * reading means anything: under OIDC the provider's screens replace ours, and with
 * no sign-in there is nothing to secure. The Security tab's route redirects to
 * Profile when this is false rather than drawing an empty tab.
 *
 * ITS OWN FILE, NOT AN EXPORT OF THE COMPONENT'S: a module that exports components
 * and a function breaks fast refresh for every component in it.
 */
export function securityApplies(signIn: AccountSignIn, account: AccountOverview): boolean {
  return signIn.mode === "auth0" && account.authEnabled;
}

/**
 * The Account tabs the strip must not draw. A tab that redirects away on arrival is
 * a link that looks broken, so the strip leaves it out where the route would send the
 * reader to Profile. Decided from the sign-in mode alone, which is what
 * `account.authEnabled` is too (both read `resolveAuthConfig().mode === "auth0"`), so
 * the layout does not repeat the page's account read to find out.
 */
export function hiddenAccountTabs(signIn: { mode: AccountSignIn["mode"] }): string[] {
  return signIn.mode === "auth0" ? [] : ["security"];
}
