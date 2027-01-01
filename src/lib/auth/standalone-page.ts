/* PLAIN HTML, NOT REACT VIEWS, on purpose. `oidc.ts` answers from the proxy before any page
   renders, for a reader who has no session yet, and `app/oauth/authorize` is a route handler
   that otherwise only redirects, so there is no frame or design-system page to put these in.
   The head makes them readable on a phone and in either colour scheme. */
/* The look of the app's sign-in card (`AuthCard`), in a few lines of CSS: a centred card,
   the system font, and the same two colour schemes, so a refusal does not read as a crash. */
const PAGE_STYLE = "body{margin:0;min-height:100vh;display:grid;place-items:center;font:14px/1.5 system-ui,sans-serif;" +
  "background:#fbfbf9;color:#111}main{box-sizing:border-box;width:min(418px,calc(100vw - 32px));padding:28px;border:1px solid #e4e4e0;" +
  "border-radius:14px;background:#fff}h1{font-size:22px;line-height:1.2;margin:0 0 10px}p{margin:0 0 20px;color:#555}" +
  "a,button{display:block;box-sizing:border-box;width:100%;text-align:center;padding:9px;border:0;border-radius:8px;" +
  "background:#111;color:#fff;font:inherit;text-decoration:none;cursor:pointer}" +
  "@media (prefers-color-scheme:dark){body{background:#111;color:#eee}main{background:#1a1a1a;border-color:#333}" +
  "p{color:#aaa}a,button{background:#eee;color:#111}}";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

type Way = { label: string } & ({ href: string } | { postTo: string });

/** A page with one way on: a link, or a button that posts. Every argument is text and is escaped. */
export const standalonePage = (title: string, heading: string, text: string, way: Way) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">' +
  `<title>${escape(title)}</title><style>${PAGE_STYLE}</style></head><body><main><h1>${escape(heading)}</h1><p>${escape(text)}</p>` +
  ("href" in way
    ? `<a href="${escape(way.href)}">${escape(way.label)}</a>`
    : `<form method="post" action="${escape(way.postTo)}"><button type="submit">${escape(way.label)}</button></form>`) +
  "</main></body></html>";
