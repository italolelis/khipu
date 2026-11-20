/* ---------------------------------------------------------------------------
   THE PARTS OF THE MANAGEMENT API'S MODULE THAT DO NOT TALK TO AUTH0: whether it
   is configured, and the error its calls throw.

   They live apart from `management.ts` because that module is `server-only` and
   cannot be imported by a test, and the account Service (src/services/account.ts)
   needs both to decide what to say — "is there anything to ask" and "was that
   refusal Auth0's" — without loading the module that makes the calls. The Service
   loads that one lazily, so a test that replaces the outbound calls never loads it
   at all. `management.ts` re-exports both, so no other importer changes.
--------------------------------------------------------------------------- */

export const managementEnabled = Boolean(
  process.env.AUTH0_DOMAIN && process.env.AUTH0_M2M_CLIENT_ID && process.env.AUTH0_M2M_CLIENT_SECRET,
);

export class ManagementError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

/* ---------------------------------------------------------------------------
   WHAT A REFUSAL FROM THE SIGN-IN SERVICE SAYS TO THE READER.

   These messages reach the Account page, as `problem` and as the text of a refused
   change. They used to be the provider's own, so a reader was told to check "that
   the M2M application is authorised for the Management API with read:users". The
   machinery is not the reader's business and that sentence is not theirs to act on,
   so the provider's detail goes to the server log for whoever runs the instance
   (`providerRefusal`) and the reader is told about their own change.

   AN ALLOW-LIST, NOT A LIST OF BANNED WORDS. The first version passed any 400
   through unless it named the machinery, and review fed it `Missing required
   parameter: audience` and a raw JSON body, both of which reached the reader. A
   refusal is passed on only when it is one of the few that are about the reader's
   own change and that they can act on — an address already in use, a password too
   weak — and in Khipu's words, not the provider's. Everything else is a sentence
   per kind of failure. Wrong in this direction costs a vaguer message; wrong in the
   other is the leak.
--------------------------------------------------------------------------- */

/** The refusals worth telling the reader about, recognised in the provider's text, said in ours. */
const ABOUT_YOUR_CHANGE: Array<[RegExp, string]> = [
  [/email.*already exists|already (exists|in use)|user already exists/i,
    "That email address is already used by another sign-in. Nothing was changed."],
  [/password.*(too weak|strength)|PasswordStrengthError/i,
    "That password is too easy to guess. Nothing was changed."],
  [/invalid.*email|email.*invalid|not a valid email/i,
    "That does not look like an email address. Nothing was changed."],
];

/**
 * The provider's error text, from whatever shape the body came in: its Management
 * API answers `{ message }`, its authentication API `{ error, error_description }`,
 * and some endpoints answer plain text. One reader for all three, so no path hands
 * a raw JSON body onward.
 */
export function providerDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown; error_description?: unknown; description?: unknown; error?: unknown };
    const said = [parsed.message, parsed.error_description, parsed.description, parsed.error].find((v) => typeof v === "string");
    if (typeof said === "string") return said;
  } catch { /* not JSON: the body is the text */ }
  return body;
}

export function failureMessage(status: number, detail: string): string {
  if (status >= 400 && status < 500) {
    const known = ABOUT_YOUR_CHANGE.find(([pattern]) => pattern.test(detail));
    if (known) return known[1];
  }
  if (status === 401 || status === 403) {
    return "Khipu does not have permission to change your sign-in settings right now. Nothing was changed.";
  }
  if (status === 404) return "Khipu could not find your sign-in settings. Nothing was changed.";
  if (status === 429) return "Too many changes at once. Wait a minute and try again. Nothing was changed.";
  if (status >= 400 && status < 500) return "That change was refused. Nothing was changed.";
  return "Your sign-in settings could not be reached just now. Nothing was changed. Try again in a moment.";
}

/**
 * A refusal from the provider, made into the error the Account page shows, with the
 * provider's own detail written to the server log first — `docs/self-hosting/deploy.md` tells
 * operators to look for exactly this line. `log` is a parameter so a test can read it.
 */
export function providerRefusal(
  what: string, status: number, body: string, log: (line: string) => void = console.error,
): ManagementError {
  const detail = providerDetail(body);
  log(`[account] the identity provider refused ${what} (${status}): ${detail}`);
  return new ManagementError(failureMessage(status, detail), status);
}
