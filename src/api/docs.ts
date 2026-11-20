/* ---------------------------------------------------------------------------
   THE RENDERED REFERENCE: Redoc, served from this process, no CDN.

   WHY REDOC, VENDORED. The reference has to work on a host with no outbound
   network and must not make a reader's browser phone a third party about which
   API they are looking at. Redoc ships a single self-contained bundle
   (`redoc.standalone.js`, MIT) that renders from the spec URL. Scalar is the
   other candidate; its package is 47 MB of Vue and a client, against Redoc's
   1.1 MB file. The bundle lives in `api/vendor/redoc/` WITH ITS LICENSE rather
   than as a dependency, because `redoc` on npm pulls React, styled-components
   and mobx as peers for an app that only wants the prebuilt file. Upgrading it
   is replacing that file with one from `npm pack redoc` (version in `VERSION`).

   THE PAGE IS STATIC HTML AND A CUSTOM ELEMENT, with NO inline script, so the
   CSP can say `script-src 'self'`. Redoc builds its search index in a worker
   made from a blob and styles itself with inline styles; those two are the only
   allowances, and nothing may be fetched from anywhere but this origin.

   URLS ARE RELATIVE (`openapi.yaml`, `docs/redoc.js`), because the same page is
   `/api/docs` here and `/docs` behind a host that strips `/api`.
--------------------------------------------------------------------------- */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DOCS_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src blob:",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** System fonts: Redoc's default theme names Google-hosted ones. */
const THEME = JSON.stringify({
  typography: {
    // Unquoted multi-word family names: the theme is a JSON attribute, and a quote of either kind would end it.
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
    headings: { fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif" },
    code: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
  },
});

export function docsHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Khipu API</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; }</style>
</head>
<body>
<redoc spec-url="openapi.yaml" hide-hostname="true" theme="${THEME.replaceAll('"', "&quot;")}"></redoc>
<script src="docs/redoc.js"></script>
</body>
</html>
`;
}

let bundle: string | undefined;

/** The vendored Redoc bundle. Read once; a few hundred kilobytes that cannot change under a running process. */
export function redocBundle(): string {
  bundle ??= readFileSync(
    /* turbopackIgnore: true */ join(process.cwd(), "api", "vendor", "redoc", "redoc.standalone.js"), "utf8");
  return bundle;
}
