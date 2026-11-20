/* ---------------------------------------------------------------------------
   THE ENVIRONMENT A LOCAL PRODUCTION SERVER RUNS UNDER, in one place.

   Two callers: `npm run preview` (scripts/preview.ts), which is how a person or
   an agent looks at the app on real data, and the Playwright web server in
   `playwright.config.ts`. They were one copy in the config and a hand-typed
   copy in every session that wanted to see a page — fourteen times in one
   session, each a 250-character line — and the hand-typed copy is the one that
   drops a flag. The flags that matter are the two that keep the server from
   WRITING to the real database on a page load.

   Why each line is here is argued where it was first needed, in
   `playwright.config.ts` § webServer; this file is what both callers import.
--------------------------------------------------------------------------- */
export const PREVIEW_ENV = {
  /* A production build served by a runtime that thinks it is in development
     breaks prerendering with "useContext of null". Asserted in
     `build-env.test.ts`. */
  NODE_ENV: "production",
  /* No Auth0, so the app takes its self-hosted path and resolves the sole user
     directly. The dev server on :3000 has them set and asks for a login, which
     is why reusing it does not get anyone a page. */
  // Preview is deliberately single-user even on an OIDC deployment.
  OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "", OIDC_SESSION_SECRET: "",
  OIDC_CLIENT_SECRET_FILE: "", OIDC_SESSION_SECRET_FILE: "", OIDC_LOGOUT_URL: "",
  AUTH0_DOMAIN: "", AUTH0_CLIENT_ID: "", AUTH0_CLIENT_SECRET: "",
  AUTH0_M2M_CLIENT_ID: "", AUTH0_M2M_CLIENT_SECRET: "",
  /* No automatic price pulls and no automatic bank pulls. The app asks for
     both on every page load; against the real database that writes `prices`,
     `holdings.marketValue` and, for a source sync, transactions. */
  KHIPU_NO_AUTO_PRICES: "1",
  KHIPU_NO_AUTO_SYNC: "1",
} as const;
