"use client";
import { useState, useTransition } from "react";
import { Fingerprint, KeyRound, Loader2, Mail, Trash2, UserRound } from "lucide-react";
import { passkey } from "@auth0/nextjs-auth0/client";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { Callout } from "@/components/ui/section";
import { removeSignInMethod, requestPasswordReset, startGoogleLink } from "@/app/account/actions";
import { useRefresh } from "@/lib/use-refresh";
import {
  addPasskey, PASSKEY_MESSAGE, type Credentials, type PasskeyClient,
} from "@/lib/auth/passkey-flow";
import type { MethodKind, SignInMethods as Data } from "@/services/sign-in-methods";
import { said, SaidLine, type Said } from "./Said";

/* ---------------------------------------------------------------------------
   "How you sign in", inside Sign-in & security on /account (khipu-private#310): every way you
   can get into Khipu, in one list, with the things you can do to it: add a passkey,
   link Google, add or reset a password, and take one away.

   NOT A CARD OF ITS OWN ANY MORE. It was "Sign-in methods", a second card beside
   one holding the password and two-factor, so the password appeared in both and
   "how do I get in" had two answers. Google, Apple and GitHub each file all of it
   under one security section (docs/research/account-page-research.md § 2); this list is now
   the first half of that section and `SecondStep` the second.

   A PASSKEY ROW SAYS WHEN IT WAS LAST USED AND WHETHER IT SYNCS, because that is
   how a person tells which one to remove (web.dev, passkey management). The words
   are FIDO's, "syncs across your devices" and "this device only", never "synced"
   or "device-bound". Nothing is said when the provider said nothing.

   AND IT IS NAMED BY THE APP THAT HOLDS IT (khipu-private#328): "Google Password Manager" is
   the row's title, with that app's icon, light or dark to match the theme, and
   "Passkey · Pixel" beneath it, so five passkeys are not five rows titled
   "Passkey". The Service resolved the name; this lays it out, and says a device
   named after its app once. An unknown app keeps "Passkey", the device name and
   the plain icon.

   THE PASSWORD IS RESET FROM ITS OWN ROW. The link goes by email, so a new
   password never passes through Khipu and a borrowed session cannot set one.

   PLAIN WORDS FOR A BEGINNER, AND "IDENTITY" IS NOT ONE OF THEM. The list says
   "Passkey", "Google", "Password" and "Email codes", with the device name or the
   address beside them. A provider's name for something (a connection, an
   authenticator, a subject) is never on this screen; `sign-in-methods.test.tsx`
   searches for the words that must not be.

   A METHOD THAT CANNOT BE REMOVED SAYS WHY instead of a dead button. Whether the
   LAST one can go is decided by the Service, which refuses; the button here being
   disabled on a one-item list is courtesy and not the guard.

   THE PASSKEY IS SAVED BY THE BROWSER AND THE SDK, as at sign-up (khipu-private#309): this
   component only runs `addPasskey` and tells the Service afterwards, for the log.
--------------------------------------------------------------------------- */

const ICON: Record<MethodKind, typeof KeyRound> = {
  passkey: Fingerprint, google: UserRound, password: KeyRound, "email-code": Mail, other: UserRound,
};


export function SignInMethods({
  data, notice = null, client = passkey, credentials,
}: {
  data: Data;
  /** What the page was told when the browser came back from Google. */
  notice?: string | null;
  /** The browser's passkey parts. Tests pass stubs; the page passes nothing. */
  client?: PasskeyClient;
  credentials?: Credentials;
}) {
  const [pending, start] = useTransition();
  const refresh = useRefresh();
  const [say, setSay] = useState<Said>(notice ? { ok: true, text: notice } : null);
  const { methods, readable, canEdit, canSetPassword, hasPassword } = data;
  const only = methods.length === 1;
  const busy = pending || !canEdit;

  const run = (fn: () => Promise<{ ok: boolean; message: string; reauth?: boolean }>) =>
    start(async () => setSay(said(await fn())));

  const addAPasskey = () => start(async () => {
    const r = await addPasskey(client, credentials ?? (typeof navigator === "undefined" ? undefined : navigator.credentials));
    if (!r.ok) {
      /* The proxy refused the enrolment until the person signs in again (khipu-private#327); the
         link is the same one a refused Operation carries. */
      setSay({ ok: false, text: PASSKEY_MESSAGE[r.problem], ...(r.problem === "sign-in-again" ? { reauth: true } : {}) });
      return;
    }
    /* The audit row is written by the proxy as the SDK enrols (X-2189e3ed8c), not asked for
       from here: a page-triggered write was one any session could make, or skip. */
    setSay({ ok: true, text: "Passkey added." });
    refresh();
  });

  const linkGoogle = () => start(async () => {
    const r = await startGoogleLink();
    if (r.ok) window.location.assign(r.url);
    else setSay(said(r));
  });

  return (
    <div className="flex flex-col gap-3" data-slot="sign-in-methods">
      <h3 className="text-[12.5px] font-medium">How you sign in</h3>

      {!canEdit && (
        <Callout>
          {readable
            ? "Changing how you sign in is not available on this Khipu."
            : "We could not read your passkeys just now, so the list may be missing some and nothing can be changed. Try again in a moment."}
        </Callout>
      )}

      {methods.length === 0 ? (
        <p className="text-[12.5px] text-muted-foreground">
          No sign-in methods are listed for you yet. Add a passkey below.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {methods.map((m) => {
            const Icon = ICON[m.kind];
            const lastOne = only && m.removable;
            /* `hasPassword` is false for the placeholder row a failed read leaves, so
               it is never offered a reset it might not have. */
            const resettable = m.kind === "password" && hasPassword && canSetPassword;
            const app = m.provider?.name ?? null;
            /* A device named after its app ("Windows Hello") is said once. */
            const device = m.detail && m.detail !== app ? m.detail : null;
            const facts = [
              app ? m.label : null,
              device,
              m.syncs === true ? "syncs across your devices" : m.syncs === false ? "this device only" : null,
            ].filter(Boolean).join(" · ");
            const icon = m.provider?.icon;
            return (
              <li key={m.key} data-method={m.kind} data-record
                className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex items-center gap-2 text-[12.5px]">
                    {/* Decorative: the app's name is the text beside it. A plain <img>,
                        never inlined, so an SVG from the list cannot run anything. One
                        image when one icon serves both themes, two when it does not. */}
                    {icon && icon.light === icon.dark && (
                      <img src={icon.light} alt="" className="size-3.5 shrink-0 rounded-[3px]" />
                    )}
                    {icon && icon.light !== icon.dark && (
                      <>
                        <img src={icon.light} alt="" className="size-3.5 shrink-0 rounded-[3px] dark:hidden" />
                        <img src={icon.dark} alt="" className="size-3.5 shrink-0 rounded-[3px] hidden dark:block" />
                      </>
                    )}
                    {!icon && <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                    <span className="truncate font-medium">{app ?? m.label}</span>
                    {m.current && <span className="shrink-0 text-[11px] text-muted-foreground">in use now</span>}
                  </span>
                  {(facts || m.lastUsedAt || m.addedAt) && (
                    <span className="truncate pl-[22px] text-[11.5px] text-muted-foreground">
                      {facts}
                      {facts && (m.lastUsedAt || m.addedAt) && " · "}
                      {m.lastUsedAt
                        ? <>last used <Dt iso={m.lastUsedAt.slice(0, 10)} /></>
                        : m.addedAt && <>added <Dt iso={m.addedAt.slice(0, 10)} /></>}
                    </span>
                  )}
                  {(!m.removable || lastOne) && !resettable && (
                    <span className="pl-[22px] text-[11.5px] text-muted-foreground">
                      {lastOne ? "Your only way in, so it cannot be removed. Add another first." : m.whyNot}
                    </span>
                  )}
                </span>
                {resettable && (
                  <Button size="sm" variant="ghost" className="h-7 text-[12px]" disabled={busy} onClick={() => run(requestPasswordReset)}>
                    Change by email
                  </Button>
                )}
                {m.removable && !lastOne && (
                  <Button
                    variant="ghost" size="icon" disabled={busy}
                    aria-label={`Remove ${m.label}${app || device ? ` (${[app, device].filter(Boolean).join(", ")})` : ""}`}
                    onClick={() => run(() => removeSignInMethod(m.key))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={addAPasskey}>
          {pending ? <><Loader2 className="size-3.5 animate-spin" /> Waiting…</> : "Add a passkey on this device"}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={linkGoogle}>
          Add Google
        </Button>
        {canSetPassword && readable && !hasPassword && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(requestPasswordReset)}>
            Add a password
          </Button>
        )}
      </div>

      {!canSetPassword && (
        <span className="text-[11.5px] text-muted-foreground">
          There is no password option because you sign in with emailed codes or Google, and a
          password cannot be added to those. A passkey is the other way to skip the email.
        </span>
      )}

      <SaidLine say={say} />
    </div>
  );
}
