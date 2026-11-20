import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

/* ---------------------------------------------------------------------------
   WHO SEES /login AND /signup. khipu-private#306.

   Self-hosted mode renders neither page and goes to the app; a visitor who is
   already signed in goes home; only an anonymous visitor on an Auth0 install gets
   the form. The visitor is the one stub — `signInVisitor` is what reads the SDK's
   session — and `redirect` is replaced by a throw so the target can be asserted.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const asExports = (exports: object) =>
  ({ [EXPORTS_KEY]: exports } as unknown as Parameters<typeof mock.module>[1]);

let visitor: "self-hosted" | "signed-in" | "anonymous" = "anonymous";
let provider: { mode: "auth0" } | { mode: "oidc"; home: string } = { mode: "auth0" };
mock.module("@/lib/auth/current", asExports({ signInVisitor: async () => visitor, signInProvider: () => provider }));
/* The login page reads one cookie (the notice after a refused Google link); there is no request here. */
mock.module("next/headers", asExports({ cookies: async () => ({ get: () => undefined }) }));
mock.module("next/navigation", asExports({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
}));

const pages = {
  "/login": (await import("@/app/login/page")).default,
  "/signup": (await import("@/app/signup/page")).default,
};

for (const [route, Page] of Object.entries(pages)) {
  const open = (returnTo?: string) => Page({ searchParams: Promise.resolve({ returnTo }) });

  test(`${route}: self-hosted mode renders no page and redirects home`, async () => {
    visitor = "self-hosted";
    await assert.rejects(open(), /redirect:\//);
  });

  test(`${route}: a signed-in visitor is sent home`, async () => {
    visitor = "signed-in";
    await assert.rejects(open(), /redirect:\//);
  });

  test(`${route}: an anonymous visitor gets the form`, async () => {
    visitor = "anonymous";
    const html = renderToStaticMarkup(await open());
    assert.match(html, /Send me a code/);
  });

  test(`${route}: a return path is kept, and a foreign one is dropped`, async () => {
    visitor = "anonymous";
    assert.match(renderToStaticMarkup(await open("/goals")), /returnTo=%2Fgoals/);
    const foreign = renderToStaticMarkup(await open("//evil.example"));
    assert.doesNotMatch(foreign, /evil\.example/);
  });
}

/* UNDER OIDC /login IS ONE BUTTON (khipu-private#394 story 5): the provider owns every credential, so none of
   the Auth0 headless flows is drawn, and the button carries the return path, cut to this site.
   (/signup never renders under OIDC: the proxy sends it to /auth/login, tested in oidc.test.ts.) */
test("/login under OIDC: one Sign in to the provider, no Auth0 form, the return path kept and cut", async () => {
  const { pageContract } = await import("@/views/__tests__/render");
  provider = { mode: "oidc", home: "https://id.example/" };
  visitor = "anonymous";
  try {
    const open = (returnTo?: string) => pages["/login"]({ searchParams: Promise.resolve({ returnTo }) });
    const html = renderToStaticMarkup(await open("/goals"));
    pageContract(html, "/login");
    assert.deepEqual([...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]), ["/auth/login?returnTo=%2Fgoals"]);
    assert.doesNotMatch(html, /Send me a code|passkey|Google|<input|<form/i);
    assert.match(html, /sign-in provider/i, "it says where the button goes");
    assert.doesNotMatch(renderToStaticMarkup(await open("//evil.example")), /evil\.example/);
    visitor = "signed-in";
    await assert.rejects(open(), /redirect:\//);
  } finally {
    provider = { mode: "auth0" };
    visitor = "anonymous";
  }
});
