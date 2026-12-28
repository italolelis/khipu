/* PLAIN HTML, NOT REACT VIEWS, on purpose. `oidc.ts` answers from the proxy before any page
   renders, for a reader who has no session yet, and `app/oauth/authorize` is a route handler
   that otherwise only redirects, so there is no frame or design-system page to put these in.
   The head makes them readable on a phone and in either colour scheme. */
/* The look of the app's sign-in card (`AuthCard`), in a few lines of CSS: a centred card,
   the system font, and the same two colour schemes, so a refusal does not read as a crash. */
const PAGE_STYLE = "body{margin:0;min-height:100vh;display:grid;place-items:center;font:14px/1.5 system-ui,sans-serif;" +
  "background:#fbfbf9;color:#111}main{width:min(360px,calc(100vw - 32px));padding:28px;border:1px solid #e4e4e0;" +
  "border-radius:14px;background:#fff}h1{font-size:22px;line-height:1.2;margin:0 0 10px}p{margin:0 0 20px;color:#555}" +
  "a{display:block;text-align:center;padding:9px;border-radius:8px;background:#111;color:#fff;text-decoration:none}" +
  "@media (prefers-color-scheme:dark){body{background:#111;color:#eee}main{background:#1a1a1a;border-color:#333}" +
  "p{color:#aaa}a{background:#eee;color:#111}}";

/**
 * A page with one way on. NOTHING IS ESCAPED, so every argument is Khipu's own words and
 * never anything a request said.
 */
export const standalonePage = (title: string, heading: string, text: string, link: { href: string; label: string }) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">' +
  `<title>${title}</title><style>${PAGE_STYLE}</style></head><body><main><h1>${heading}</h1><p>${text}</p>` +
  `<a href="${link.href}">${link.label}</a></main></body></html>`;
