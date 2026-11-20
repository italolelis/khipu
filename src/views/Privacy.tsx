import type { ReactNode } from "react";
import Link from "next/link";
import { Page, PageTitle } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import type { SignInProvider } from "@/lib/auth/current";

/* ---------------------------------------------------------------------------
   What Khipu does with your information, in words a person new to money apps
   can follow. khipu-private#308, from the spec in khipu-private#303 (user stories 28 and 29).

   EVERY SENTENCE HERE IS A CLAIM ABOUT THE CODE, so each paragraph names the
   file it was checked against. A privacy page that drifts from the app is worse
   than none, so when one of those files changes, this page is the thing to
   re-read. The numbered comments say what was checked and what was NOT claimed.

   A TITLE AND NO FIGURE: it is on `TITLE_ROUTES` in `lib/page-contract.ts`, for
   the same reason as the two configuration routes — it reports nothing about
   anyone's money, so there is no figure for a hero card to hold.

   IT LIVES OUTSIDE THE DASHBOARD GROUP (`app/privacy`) and the proxy lets the one
   literal path through, because the people who most need it are deciding whether
   to sign up and cannot see the dashboard yet. It reads no database and no
   session, so it renders the same for everyone — except for WHICH sign-in provider
   it names, which is the deployment's configuration and not the reader's session
   (ADR-0018): an OIDC deployment never contacts Auth0, so it must not say it does.

   WORDS THAT WERE DELIBERATELY NOT USED. Nothing in the app is "encrypted" without
   saying in the same breath what that does and does not protect, because
   docs/self-hosting/encryption.md exists to stop that claim being made loosely.
--------------------------------------------------------------------------- */

const P = ({ children }: { children: ReactNode }) => (
  <p className="text-[13.5px] leading-relaxed">{children}</p>
);
const Ul = ({ children }: { children: ReactNode }) => (
  <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13.5px] leading-relaxed">{children}</ul>
);

export function Privacy({ signIn }: { signIn: SignInProvider }) {
  return (
    <Page
      title={
        <PageTitle description="What Khipu keeps about you, where it keeps it, and who can read it.">
          Privacy
        </PageTitle>
      }
    >
      {/* 1. WHAT IS STORED.
          - Accounts, transactions, holdings, prices: the tables in `db/schema.ts`
            (README "What this is"; imports arrive from the sources you connect or
            the files you upload).
          - Name and email: `users.email` and `users.name`, written on first sign-in
            by `userIdForAuth0Sub` in `lib/auth/current.ts`.
          - Bank logins and the AI key: `lib/sources/credentials.ts`, sealed by
            `lib/crypto.ts` (README "Credentials are verified before they are
            saved, encrypted at rest"; the OpenRouter card says the same of its key).
          NOT CLAIMED: that the transactions themselves are encrypted. They are not
          (docs/self-hosting/encryption.md § "Where the data sits": a dump holds the history in the
          clear), and saying "your data is encrypted" would be the false sentence. */}
      <Section title="What Khipu stores">
        <Ul>
          <li>
            The accounts, transactions, investments and prices you bring in, either by
            connecting a bank or broker or by uploading a file you downloaded from them.
          </li>
          <li>
            Your own choices on top of that: categories, rules, budgets, goals and settings.
          </li>
          <li>Your name and email address, if you signed in with one.</li>
          <li>
            Any bank logins you connect, so Khipu can fetch your data again later, and your
            AI key if you add one.
          </li>
        </Ul>
      </Section>

      {/* 2. WHERE.
          - SQLite default and `data/` contents: `data/README.md`.
          - Postgres is a separate server reached over the network: docs/self-hosting/encryption.md §
            "Where the data sits" and README "Neither is shared with any other party
            except the services you explicitly connect".
          NOT CLAIMED: "on this machine". With Postgres that is false, which is also
          why the footer sentence was changed (`app/(dashboard)/layout.tsx`). */}
      <Section title="Where it is kept">
        <P>
          In your own database, which belongs to whoever runs this copy of Khipu. On a single
          computer that is a file in Khipu&apos;s data folder. If the person running Khipu chose a
          database server instead, it is kept there, and that server may be a different
          machine reached over a network. Either way, there is no company database behind
          Khipu that we copy it to.
        </P>
      </Section>

      {/* 3. WHO CAN READ IT.
          - You: every table carries a `userId` and every read is scoped to it
            (AGENTS.md § Data safety, `lib/__tests__/isolation.test.ts`), so another
            person with their own login does not see yours.
          - A program holding your access token: ADR-0010, "a token is always its
            owner" — it reads as you, and you can revoke it on the Account page
            (`components/account/TokensSection.tsx`).
          - The operator: docs/self-hosting/encryption.md § "The threat we are designing against" and
            § "What this does NOT buy". The key is read by the app process from
            KHIPU_KEY or KHIPU_KEYFILE (`lib/crypto.ts`), so whoever controls the app
            can unseal stored logins; whoever can open the database sees the
            transactions as they are.
          NOT CLAIMED: any protection against the operator. There is none. */}
      <Section title="Who can read it">
        <Ul>
          <li>You can, and only you through your own sign-in.</li>
          <li>
            Other people with a Khipu on the same server cannot see yours. Every
            record belongs to one person and every look-up is limited to that person.
          </li>
          <li>
            A program you give an &ldquo;access token&rdquo; to reads exactly what you could. An
            access token is a long secret code you make on the page where you manage your
            sign-in, and it lets that program read your Khipu without signing in. You can
            cancel it there at any time. Treat it like a password.
          </li>
          <li>
            <strong>Whoever runs the server can read everything.</strong> Your accounts and
            transactions are stored as ordinary readable data, so anyone who can open the
            database or the app can see them.
          </li>
        </Ul>
        <P>
          Stored bank logins and your AI key are scrambled, which protects them if someone
          gets a stray copy of the database, such as a backup. It does not protect them from
          the person running Khipu, because the key that unscrambles them sits beside the
          app, where the app can read it.
        </P>
      </Section>

      {/* 4. WHAT THE SIGN-IN PROVIDER HOLDS, under OIDC (ADR-0018).
          - The provider is whichever the person running Khipu configured
            (`OIDC_ISSUER`, `lib/auth/config.ts`); the page links to its site, the issuer's origin.
          - It holds the credentials: Khipu has no password, passkey or emailed-code
            screens in this mode (`views/ProviderSignIn.tsx`, `account/page.tsx`).
          - Khipu receives identity only: subject, email, name and whether the
            email is confirmed (`callback` in `lib/auth/oidc.ts`), and keeps no
            token from it. Nothing from the financial tables is sent to it. */}
      {signIn.mode === "oidc" && (
        <Section title="What your sign-in provider holds">
          <P>
            Signing in is handled by a{" "}
            <a href={signIn.home} className="underline underline-offset-2">sign-in provider</a>{" "}
            chosen by the person running Khipu. It holds your email address, your name if you
            gave one, and the ways you sign in, along with its own record of when you signed in.
            Khipu never sees your password. Khipu learns only who you are from it, and the
            provider never receives your accounts, your balances or your transactions: never
            your finances.
          </P>
        </Section>
      )}

      {/* 4. WHAT AUTH0 HOLDS, in every other mode.
          - Khipu signs you in through Auth0 (`lib/auth0.ts`, ADR-0010, ADR-0014).
          - Auth0 holds the sign-in side: email, display name, and the ways you can
            sign in (passkey, emailed code, password, Google — ADR-0014 decision 1),
            plus its own record of sign-in activity (a property of the service, not
            of this code).
          - Khipu never receives a password (ADR-0014 decision 1).
          - Auth0 is handed identity only: `userIdForAuth0Sub` takes `sub`, email and
            name, and nothing from the financial tables is passed to it.
          - With Auth0 unset (`authEnabled` false) the app is one person on one
            machine and no sign-in service is involved (`lib/auth/current.ts`). */}
      {signIn.mode !== "oidc" && <Section title="What Auth0 holds">
        <P>
          Signing in is handled by a service called Auth0. Auth0 holds your email address, your
          name if you gave one, and the ways you can sign in (a passkey, an emailed code, a
          password, or Google), along with a record of when you signed in. Khipu never sees your
          password. Auth0 never receives your accounts, your balances or your transactions:
          never your finances.
        </P>
        <P>
          If the person running Khipu has not switched sign-in on, there is no Auth0 and nothing
          is sent to it.
        </P>
      </Section>}

      {/* 5. WHAT GOES TO AN AI MODEL.
          - Nothing without a key the owner supplies: `connectOpenRouter` in
            `app/ai/actions.ts`; `hasCredentials(scope, "openrouter")` gates
            `generateAdvice` in `lib/ai/advice.ts`.
          - On a button: the AI affordances (`components/ai/*`, `Advice.tsx`,
            `ValuationAssist.tsx`, `TermsLookup.tsx`, `ProposeBudgets.tsx`) are all
            buttons calling server actions.
          - THE ONE EXCEPTION, SAID OUT LOUD: `refreshAdviceAfterSync` in
            `lib/ai/advice.ts` regenerates the insights summary after an import or
            sync when AI is on and a key exists. "Only when you press a button"
            would be false, so it is not what the page says.
          - What is sent is shown by the OpenRouter card in Settings:
            `components/settings/OpenRouterCard.tsx`, whose link reads
            "Show exactly what gets sent". The page quotes that label so a reader
            can find it, and `views/__tests__/privacy.test.tsx` pins the quote.
          - Prices and exchange rates: README table. Symbols, ISINs and currency
            pairs only. */}
      <Section title="What goes to an AI model">
        <P>
          Nothing, until you add your own OpenRouter key in{" "}
          <Link href="/settings" className="underline underline-offset-2">Settings</Link>.
          Without a key, no AI model is ever contacted. With one, text is sent when you
          press an AI button, such as asking for rule suggestions or a written review. The
          one thing that happens by itself: after you import or sync, the insights summary is
          written again, but only while AI is switched on and a key is saved.
        </P>
        <P>
          Settings, under AI, has a link called &ldquo;Show exactly what gets sent&rdquo;. It shows the
          real text that would leave, before you run anything. There is also a switch in Settings that turns AI off
          completely.
        </P>
        <P>
          Separately, looking up prices and exchange rates sends only investment codes and
          currency pairs to the price services, never your balances.
        </P>
      </Section>

      {/* 6. DELETING EVERYTHING.
          THERE IS NO "DELETE MY ACCOUNT" BUTTON — a search of `services/` for one
          finds none (the closest is deleting an Auth0 sign-in method on the
          Account page) — AND THE PAGE SAYS SO instead of implying one.
          - SQLite: `data/README.md` lists `khipu.db` as "all your accounts,
            transactions, holdings and prices" and `.keyfile` as the credentials'
            key; removing them is removing the data.
          - Postgres: the history is in the server (`data/README.md`), so it is
            removed from there.
          - Auth0's copy is Auth0's, removed in its own dashboard by whoever runs
            it. Deleting Khipu's rows does not touch it. Under OIDC the same is
            true of the configured provider, so the sentence names that instead. */}
      <Section title="How to delete everything">
        <P>
          There is no one-click way to delete your Khipu yet. Deleting is done where the data
          lives:
        </P>
        <Ul>
          <li>
            If you run Khipu on your own computer, stop it and delete the files{" "}
            <code className="font-mono text-[12.5px]">khipu.db</code> and{" "}
            <code className="font-mono text-[12.5px]">.keyfile</code> in its{" "}
            <code className="font-mono text-[12.5px]">data</code> folder. Delete any backups you made as well.
          </li>
          <li>
            If it uses a database server, remove the Khipu database on that server, and any dumps
            taken from it.
          </li>
          <li>
            If someone else runs Khipu for you, ask them to remove your records, and your sign-in
            from {signIn.mode === "oidc" ? "the sign-in provider" : "Auth0"}, which is kept separately.
          </li>
        </Ul>
        <P>
          <Link href="/" className="underline underline-offset-2">Back to Khipu</Link>
        </P>
      </Section>
    </Page>
  );
}
