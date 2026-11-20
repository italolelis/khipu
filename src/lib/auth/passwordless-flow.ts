/* ---------------------------------------------------------------------------
   The email-code steps of /login and /signup, apart from the screen. khipu-private#306.

   A SMALL MODULE WITH THE SDK PASSED IN, so the one thing worth testing here —
   what each way a code can fail says to the reader — runs with a stub in
   place of Auth0 and no browser. The view hands over the SDK's own client; no
   test reaches the tenant.

   WHY THE FAILURES ARE SORTED INTO FOUR. The reader can do exactly one of four
   things next: retype the code, ask for a new one, wait, or check their
   connection. Auth0 reports the same shape for most of them (`invalid_grant`
   for a wrong code AND, on some tenants, for an expired one), so the sort looks
   at the words Auth0 sends as well as the status, and the unsure case is
   "wrong" — "check the digits, or ask for a new code" is the advice that is
   right for both.
--------------------------------------------------------------------------- */

/** What went wrong, in the terms of what the reader should do next. */
export type CodeProblem = "wrong" | "expired" | "rate-limited" | "unreachable";

/** What each problem says. Plain words, and every one ends in what to do. */
export const PROBLEM_MESSAGE: Record<CodeProblem, string> = {
  wrong: "That code is not right. Check the six digits in your email and try again, or ask for a new code.",
  expired: "That code has run out of time. Ask for a new one and type it in straight away.",
  "rate-limited": "You have asked for too many codes. Wait a few minutes, then try again.",
  unreachable: "We could not reach the sign-in service. Check your connection and try again.",
};

/** The part of the SDK's passwordless client these steps use. */
export interface CodeClient {
  start(o: { connection: "email"; email: string; send: "code" }): Promise<void>;
  verify(o: { connection: "email"; email: string; verificationCode: string }): Promise<void>;
}

export type StepResult = { ok: true } | { ok: false; problem: CodeProblem };

/** Auth0's error fields, whichever shape the SDK threw them in. */
function wordsOf(err: unknown): string {
  if (typeof err !== "object" || err === null) return "";
  const e = err as Record<string, unknown>;
  return [e.error, e.error_description, e.code, e.message, e.status]
    .filter((v) => typeof v === "string" || typeof v === "number").join(" ").toLowerCase();
}

export function classifyCodeError(err: unknown): CodeProblem {
  const words = wordsOf(err);
  if (/too_many|too many|rate.?limit|\b429\b|blocked/.test(words)) return "rate-limited";
  if (/expire/.test(words)) return "expired";
  if (/client_error|network|failed to fetch|fetch failed/.test(words)) return "unreachable";
  /* Unsure is "wrong": see the header. */
  return "wrong";
}

async function attempt(run: () => Promise<void>): Promise<StepResult> {
  try {
    await run();
    return { ok: true };
  } catch (err) {
    return { ok: false, problem: classifyCodeError(err) };
  }
}

/** Ask Auth0 to email a six-digit code. A code, never a link: the person types it where they are. */
export const requestCode = (client: CodeClient, email: string) =>
  attempt(() => client.start({ connection: "email", email, send: "code" }));

/** Check the code. On success the SDK has already set the session cookie. */
export const confirmCode = (client: CodeClient, email: string, code: string) =>
  attempt(() => client.verify({ connection: "email", email, verificationCode: code }));

/** How many digits a code has. */
export const CODE_LENGTH = 6;

/**
 * Whatever was typed or pasted, as the digits in it.
 *
 * A pasted code arrives as "123 456", "123-456" or with a trailing newline from a
 * mail client; keeping the digits is what makes pasting work, and it is why the
 * field sets no `maxLength` — a browser cuts a paste at the limit BEFORE this runs.
 */
export const cleanCode = (raw: string) => raw.replace(/\D/g, "").slice(0, CODE_LENGTH);

/** Enough of an address to send a code to; Auth0 does the real check. */
export const looksLikeEmail = (raw: string) => /^\S+@\S+\.\S+$/.test(raw.trim());

/** A stand-in origin: used only to ask the URL parser "does this stay on the site?". */
const SITE = "https://khipu.invalid";

/**
 * Where to land after signing in. A path on this site and nothing else.
 *
 * BY CONSTRUCTION, NOT BY LISTING BAD SHAPES. The first version refused `//` and
 * `/\`, and `"/\t/evil.example"` walked through: the URL parser DELETES tab, CR and
 * LF before it reads the host, so a browser takes that as `https://evil.example/`.
 * A list of bad prefixes loses to the next character the parser forgives, so this
 * parses the candidate against a fixed origin, accepts it only when the origin did
 * not move, and returns what the parser made of it (`pathname + search + hash`),
 * never the raw input. Control characters and backslashes are refused before
 * parsing, since a real return path has neither (they would be percent-encoded);
 * a second slash, or a `%` straight after the first, is refused because `/%2F` and
 * `/%09` are what a decoder further along turns back into one.
 */
export function safeReturnTo(raw: string | undefined | null): string {
  if (typeof raw !== "string" || raw[0] !== "/" || raw[1] === "/" || raw[1] === "%") return "/";
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(raw)) return "/";
  let url: URL;
  try { url = new URL(raw, SITE); } catch { return "/"; }
  if (url.origin !== SITE) return "/";
  const path = url.pathname + url.search + url.hash;
  return path[0] === "/" && path[1] !== "/" ? path : "/";
}
