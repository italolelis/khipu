"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { passkey, passwordless } from "@auth0/nextjs-auth0/client";
import { AuthCard } from "@/components/chrome/auth-card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, inputClass } from "@/components/ui/field";
import { Page, PageTitle } from "@/components/ui/page";
import { Callout } from "@/components/ui/section";
import type { Handoffs } from "@/lib/auth/handoff";
import {
  cleanCode, CODE_LENGTH, confirmCode, looksLikeEmail, PROBLEM_MESSAGE, requestCode, safeReturnTo,
  type CodeClient, type CodeProblem,
} from "@/lib/auth/passwordless-flow";
import {
  addPasskey, alreadyOffered, conditionalSignIn, detectCapability, markOffered, PASSKEY_MESSAGE, signInWithPasskey,
  type Credentials, type OfferStore, type PasskeyCapability, type PasskeyClient, type PasskeyProblem,
} from "@/lib/auth/passkey-flow";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   /login and /signup: one view, two wordings. khipu-private#306, from the spec in khipu-private#303.

   THE USUAL WAY IN IS AN EMAILED CODE, so it is the form. Google and a password
   sit below it as hand-offs to Auth0's own screen — links, not buttons, because
   they leave this page. Khipu never receives a password.

   PASSKEYS (khipu-private#309) SIT BESIDE THE CODE, NOT INSTEAD OF IT. A browser that can offer
   a saved passkey from the email field does so (conditional mediation: the field
   carries `autocomplete="username webauthn"`, and one tap signs in). A browser
   that cannot gets a plain "Sign in with a passkey" button. A brand-new Khipu is
   offered "Add a passkey on this device" once, right after its first code, and may
   skip it. The steps are `lib/auth/passkey-flow.ts`; this is the only place the
   SDK's real client and the browser's real credential store are passed in.

   ONE VIEW, BECAUSE THE TWO PAGES DO THE SAME THING. Auth0's passwordless
   connection signs a known address in and creates the Khipu for a new one, so
   "sign up" is not a different request, only a different welcome. Splitting it
   would be two files that drift.

   A TITLE AND NO FIGURE, on `TITLE_ROUTES`: the front door reports nothing about
   anyone's money.

   PLAIN WORDS, AND NO "ACCOUNT". The owner's rule for these pages is that a
   beginner never meets jargon at the front door, and that what they are making
   is "your Khipu". `sign-in-view.test.tsx` asserts both.

   THE STATES ARE PROPS AS WELL AS STATE (`initial`), so a test can render each
   one — code sent, wrong, expired, rate-limited, the passkey button, the offer —
   without clicking through a browser. Effects do not run in a server render, so
   what the page DOES with a passkey is `passkey-flow.test.ts`.

   AFTER A CORRECT CODE THE SDK HAS SET THE SESSION COOKIE, and the page does a
   full navigation rather than `router.push`: the dashboard layout is rendered on
   the server from that cookie, and a client-side transition would not re-read it.
--------------------------------------------------------------------------- */

export type SignInState = {
  step?: "email" | "code" | "offer";
  email?: string;
  problem?: CodeProblem;
  resent?: boolean;
  /** What the browser can do with passkeys. Unset until the page has asked it, as on the server. */
  capability?: PasskeyCapability;
  passkeyProblem?: PasskeyProblem;
};

/** The browser-side pieces of the passkey steps. Tests pass stubs; the pages pass nothing. */
export interface PasskeyDeps {
  client?: PasskeyClient;
  credentials?: Credentials;
  fetch?: typeof fetch;
  storage?: OfferStore;
}

const WORDS = {
  login: {
    title: "Sign in to Khipu",
    description: "Use your email. We will send you a code, so there is no password to remember.",
    submitCode: "Sign in",
    password: "Use a password",
    switchText: "New to Khipu?",
    switchLink: "Create your Khipu",
    switchHref: "/signup",
  },
  signup: {
    title: "Create your Khipu",
    description: "Use your email. We will send you a code, so there is no password to make up.",
    submitCode: "Create my Khipu",
    password: "Create with a password",
    switchText: "Already have a Khipu?",
    switchLink: "Sign in",
    switchHref: "/login",
  },
} as const;

export function SignIn({ mode, returnTo: asked = "/", links, initial, client = passwordless, passkeys = {}, notice }: {
  mode: "login" | "signup";
  /** Where to land afterwards. The page checks it and this checks it again: the last hop is the one that navigates. */
  returnTo?: string;
  /** The Google and password hand-offs, built on the server. */
  links: Handoffs;
  /** Start in a given step. Tests use this; the pages do not. */
  initial?: SignInState;
  /** The SDK's passwordless client. Tests pass a stub. */
  client?: CodeClient;
  /** The browser's passkey parts. Tests pass stubs. */
  passkeys?: PasskeyDeps;
  /** A plain sentence the page owes the reader, e.g. why they were signed out. */
  notice?: string;
}) {
  const target = safeReturnTo(asked);
  const words = WORDS[mode];
  const [step, setStep] = useState<"email" | "code" | "offer">(initial?.step ?? "email");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<CodeProblem | null>(initial?.problem ?? null);
  const [resent, setResent] = useState(initial?.resent ?? false);
  const [busy, setBusy] = useState(false);
  const [capability, setCapability] = useState<PasskeyCapability | null>(initial?.capability ?? null);
  const [passkeyProblem, setPasskeyProblem] = useState<PasskeyProblem | null>(initial?.passkeyProblem ?? null);
  /* Ends the quiet wait behind the email field when the reader takes another route. */
  const waiting = useRef<AbortController | null>(null);

  /* Conditional mediation: the browser offers a saved passkey from the email field.
     It starts once the page knows the browser can, and stops when the field goes
     (the code step) or the page does. A wait that is aborted is not a problem and
     says nothing; only a real failure does. */
  useEffect(() => {
    if (step !== "email") return;
    const controller = new AbortController();
    waiting.current = controller;
    let live = true;
    void (async () => {
      const found = await detectCapability(window);
      if (!live) return;
      setCapability(found);
      if (found !== "conditional") return;
      const result = await conditionalSignIn({
        credentials: passkeys.credentials ?? navigator.credentials,
        fetch: passkeys.fetch ?? window.fetch.bind(window),
        signal: controller.signal,
      });
      if (!live) return;
      if (result.ok) window.location.assign(target);
      else if (result.problem !== "cancelled") setPasskeyProblem(result.problem);
    })();
    return () => { live = false; controller.abort(); };
    // The stubs are fixed for a mount; re-running on them would restart the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, target]);

  async function signInWithSavedPasskey() {
    if (busy) return;
    waiting.current?.abort();
    setBusy(true);
    setPasskeyProblem(null);
    const result = await signInWithPasskey(passkeys.client ?? passkey);
    if (result.ok) { window.location.assign(target); return; }
    setBusy(false);
    setPasskeyProblem(result.problem);
  }

  async function saveAPasskey() {
    if (busy) return;
    setBusy(true);
    setPasskeyProblem(null);
    const result = await addPasskey(passkeys.client ?? passkey, passkeys.credentials ?? navigator.credentials);
    if (result.ok) { window.location.assign(target); return; }
    setBusy(false);
    setPasskeyProblem(result.problem);
  }

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    if (!looksLikeEmail(email)) { setProblem(null); return; }
    setBusy(true);
    const result = await requestCode(client, email.trim());
    setBusy(false);
    if (result.ok) {
      setProblem(null);
      setResent(step === "code");
      setCode("");
      setStep("code");
    } else setProblem(result.problem);
  }

  async function checkCode(e: FormEvent) {
    e.preventDefault();
    if (busy || code.length !== CODE_LENGTH) return;
    setBusy(true);
    const result = await confirmCode(client, email.trim(), code);
    if (result.ok) {
      /* A new Khipu is offered a passkey, once on this device; skipping counts. A
         returning visitor is not asked. Either way the session is already set. */
      const store = passkeys.storage ?? window.localStorage;
      if (mode === "signup" && !alreadyOffered(store)) {
        markOffered(store);
        setBusy(false);
        setStep("offer");
        return;
      }
      /* Stay busy: the page is about to be replaced. */
      window.location.assign(target);
      return;
    }
    setBusy(false);
    setProblem(result.problem);
  }

  const linkButton = cn(buttonVariants({ variant: "outline" }), "w-full");

  return (
    <AuthCard
      footer={
        step === "offer" ? undefined : (
          <>
            {words.switchText}{" "}
            <Link href={words.switchHref} className="font-medium text-foreground underline underline-offset-2">
              {words.switchLink}
            </Link>
          </>
        )
      }
    >
      <Page
        title={
          step === "offer"
            ? <PageTitle description="One more thing, if you like.">Your Khipu is ready</PageTitle>
            : <PageTitle description={words.description}>{words.title}</PageTitle>
        }
      >
        {step === "offer" ? (
          <div className="flex flex-col gap-3" data-step="offer">
            <p className="text-[13px] leading-relaxed">
              Next time you can skip the email. Save a passkey on this device and sign in with
              your fingerprint, your face or your screen lock.
            </p>
            {passkeyProblem && <PasskeyProblemNote problem={passkeyProblem} />}
            <Button type="button" onClick={() => void saveAPasskey()} disabled={busy}>
              {busy ? "Waiting for your device…" : "Add a passkey on this device"}
            </Button>
            <button type="button" disabled={busy} onClick={() => window.location.assign(target)}
              className="text-[12.5px] underline underline-offset-2">
              Not now
            </button>
          </div>
        ) : (
          <>
            {notice && <p role="status" className="text-[12.5px] text-muted-foreground">{notice}</p>}
            {step === "email" ? (
              <form onSubmit={sendCode} className="flex flex-col gap-3" noValidate>
                <Field label="Email">
                  {/* `username webauthn`: the token that lets the browser offer a saved passkey here. */}
                  <input
                    type="email" name="email" autoComplete="username webauthn" inputMode="email" required
                    value={email} onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com" className={inputClass}
                  />
                </Field>
                {problem && <Problem problem={problem} />}
                <Button type="submit" disabled={busy || !looksLikeEmail(email)}>
                  {busy ? "Sending…" : "Send me a code"}
                </Button>
              </form>
            ) : (
              <form onSubmit={checkCode} className="flex flex-col gap-3" noValidate>
                <p className="text-[13px] leading-relaxed">
                  {resent ? "We sent a new code to " : "We sent a six-digit code to "}
                  <strong className="font-medium">{email}</strong>.
                  {" "}Type it here, or paste it.
                </p>
                <Field label="Code">
                  <input
                    type="text" name="code" autoComplete="one-time-code" inputMode="numeric"
                    pattern="[0-9]*" required autoFocus aria-label="Six-digit code"
                    value={code} onChange={(e) => setCode(cleanCode(e.target.value))}
                    placeholder="123456" className={cn(inputClass, "tnum text-center text-[18px] tracking-[0.3em]")}
                  />
                </Field>
                {problem && <Problem problem={problem} />}
                <Button type="submit" disabled={busy || code.length !== CODE_LENGTH}>
                  {busy ? "Checking…" : words.submitCode}
                </Button>
                <div className="flex flex-wrap justify-between gap-2 text-[12.5px]">
                  <button type="button" onClick={() => void sendCode()} disabled={busy}
                    className="underline underline-offset-2">
                    Send a new code
                  </button>
                  <button type="button" onClick={() => { setStep("email"); setProblem(null); setCode(""); }}
                    className="underline underline-offset-2">
                    Use a different email
                  </button>
                </div>
              </form>
            )}

            {/* Only where the browser cannot offer the passkey from the field above. */}
            {step === "email" && capability === "button" && (
              <Button type="button" variant="outline" onClick={() => void signInWithSavedPasskey()} disabled={busy}>
                Sign in with a passkey
              </Button>
            )}
            {step === "email" && passkeyProblem && <PasskeyProblemNote problem={passkeyProblem} />}

            <div className="flex items-center gap-3 text-[11.5px] text-muted-foreground" role="separator">
              <span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" />
            </div>

            <div className="flex flex-col gap-2.5">
              {/* Plain anchors: these leave the app for Auth0's screen and must not be
                  prefetched or handled by the client router. */}
              <a href={links.google} className={linkButton}>Continue with Google</a>
              <a href={links.password} className={linkButton}>{words.password}</a>
            </div>

            {mode === "signup" && (
              <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                Your money details stay in the database this Khipu runs on, and whoever runs it can
                read them.{" "}
                <Link href="/privacy" className="underline underline-offset-2">Read how it works</Link>.
              </p>
            )}
          </>
        )}
      </Page>
    </AuthCard>
  );
}

function Problem({ problem }: { problem: CodeProblem }) {
  return (
    <div role="alert" data-problem={problem}>
      <Callout variant={problem === "rate-limited" ? "warn" : "danger"}>{PROBLEM_MESSAGE[problem]}</Callout>
    </div>
  );
}

/** A passkey that did not work. Cancelling is not an alarm, so it is a note and not a warning. */
function PasskeyProblemNote({ problem }: { problem: PasskeyProblem }) {
  return (
    <div role="alert" data-passkey-problem={problem}>
      <Callout variant={problem === "cancelled" ? "info" : "warn"}>{PASSKEY_MESSAGE[problem]}</Callout>
    </div>
  );
}
