#!/usr/bin/env tsx
/**
 * Make the Auth0 Universal Login page look like Khipu.
 *
 *   npm run auth0:branding -- --dry     # print what would be sent
 *   npm run auth0:branding
 *
 * WHY A SCRIPT AND NOT THE DASHBOARD. The login page is the first screen
 * anyone sees, and it is the one surface of the product whose styling lives in
 * somebody else's database. Clicking it in means it is undocumented, unversioned
 * and unreproducible in a second tenant. Here the values are DERIVED from
 * src/app/globals.css, so the login page cannot silently drift from the app.
 *
 * CREDENTIALS. Uses the temporary setup client, never the runtime one — the
 * running app must not hold a secret that can restyle the tenant. Read from
 * AUTH0_SETUP_CLIENT_ID / AUTH0_SETUP_CLIENT_SECRET and nothing else, so this
 * cannot accidentally run with the app's own credentials.
 *
 * Delete the setup application once you are happy with the result.
 */
import { readFileSync } from "node:fs";
import { config } from "dotenv";

// .env.local, not .env — that is where Auth0's own onboarding wrote the
// credentials and where .gitignore keeps them. Plain `dotenv/config` reads
// .env and would silently find nothing.
config({ path: ".env.local", quiet: true });

const DRY = process.argv.includes("--dry");

/* ---------------------------------------------------------------------------
   Read the tokens out of the stylesheet rather than restating them.

   The LIGHT palette only: Universal Login has one theme, not two, and a login
   page that ignores the OS preference is a smaller surprise than one whose
   colours have quietly diverged from the product.
--------------------------------------------------------------------------- */

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

// Bounded to the `:root` block. Not `indexOf(".dark")` — the custom-variant
// declaration at the top of the file contains that string and comes BEFORE
// `:root`, so the slice came out empty and every token read as missing.
const start = css.indexOf(":root");
const end = css.indexOf(".dark {", start);
if (start === -1 || end === -1) throw new Error("could not find the :root block in globals.css");
const light = css.slice(start, end);

function token(name: string): string {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(light);
  if (!m) throw new Error(`--${name} is not defined in globals.css`);
  return m[1]!.trim();
}

/** `0.7rem` → 11. Auth0 wants pixels; the app thinks in rem. */
function radiusPx(): number {
  const raw = token("radius");
  const n = parseFloat(raw);
  return Math.round(raw.endsWith("rem") ? n * 16 : n);
}

const T = {
  background: token("background"),
  foreground: token("foreground"),
  card: token("card"),
  primary: token("primary"),
  primaryForeground: token("primary-foreground"),
  muted: token("muted-foreground"),
  border: token("border"),
  destructive: token("destructive"),
  pos: token("pos"),
  brand: token("brand"),
  radius: radiusPx(),
};

const theme = {
  displayName: "Khipu",
  borders: {
    button_border_radius: Math.max(4, T.radius - 3),
    button_border_weight: 1,
    buttons_style: "rounded",
    input_border_radius: Math.max(4, T.radius - 3),
    input_border_weight: 1,
    inputs_style: "rounded",
    show_widget_shadow: false,   // the app uses flat cards with a hairline border
    widget_border_weight: 1,
    widget_corner_radius: T.radius,
  },
  colors: {
    /* The focus ring is the brand here too, so the login screen and the app
       agree about what the accent is. A sign-in page that greets you in a
       different colour is the first thing that makes a self-hosted app feel
       assembled from parts. */
    base_focus_color: T.brand,
    base_hover_color: T.primary,
    body_text: T.foreground,
    captcha_widget_theme: "auto",
    error: T.destructive,
    header: T.foreground,
    icons: T.muted,
    input_background: T.card,
    input_border: T.border,
    input_filled_text: T.foreground,
    input_labels_placeholders: T.muted,
    links_focused_components: T.brand,
    primary_button: T.primary,
    primary_button_label: T.primaryForeground,
    secondary_button_border: T.border,
    secondary_button_label: T.foreground,
    success: T.pos,
    widget_background: T.card,
    widget_border: T.border,
  },
  fonts: {
    // No custom font file. The app sets none either — it inherits the system
    // stack, which is the fastest possible first paint and needs no licence.
    font_url: "",
    reference_text_size: 16,
    body_text: { bold: false, size: 100 },
    buttons_text: { bold: false, size: 100 },
    input_labels: { bold: false, size: 100 },
    links: { bold: true, size: 100 },
    links_style: "normal",
    subtitle: { bold: false, size: 87.5 },
    title: { bold: true, size: 150 },
  },
  page_background: {
    background_color: T.background,
    background_image_url: "",
    page_layout: "center",
  },
  widget: {
    header_text_alignment: "center",
    logo_height: 44,
    logo_position: "center",
    logo_url: "",
    social_buttons_layout: "bottom",
  },
} as const;

if (DRY) {
  console.log(JSON.stringify(theme, null, 2));
  process.exit(0);
}

/* ------------------------------- apply it ------------------------------- */

const DOMAIN = process.env.AUTH0_DOMAIN;
const ID = process.env.AUTH0_SETUP_CLIENT_ID;
const SECRET = process.env.AUTH0_SETUP_CLIENT_SECRET;

if (!DOMAIN || !ID || !SECRET) {
  console.error(
    "Missing AUTH0_DOMAIN, AUTH0_SETUP_CLIENT_ID or AUTH0_SETUP_CLIENT_SECRET.\n" +
    "These belong to the temporary branding client, NOT the app's own credentials.",
  );
  process.exit(1);
}

const api = `https://${DOMAIN}/api/v2`;

const tokenRes = await fetch(`https://${DOMAIN}/oauth/token`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    grant_type: "client_credentials", client_id: ID, client_secret: SECRET, audience: `${api}/`,
  }),
});
if (!tokenRes.ok) {
  console.error(`✗ could not get a token (${tokenRes.status}): ${await tokenRes.text()}`);
  process.exit(1);
}
const { access_token } = await tokenRes.json() as { access_token: string };
const auth = { authorization: `Bearer ${access_token}`, "content-type": "application/json" };

// A tenant may or may not already have a theme. There is no upsert, so look
// first — POSTing over an existing theme is a 409, and PUTting a missing one
// is a 404.
const existing = await fetch(`${api}/branding/themes/default`, { headers: auth });
const [method, url] = existing.ok
  ? ["PATCH", `${api}/branding/themes/${(await existing.json() as { themeId: string }).themeId}`]
  : ["POST", `${api}/branding/themes`];

const res = await fetch(url, { method, headers: auth, body: JSON.stringify(theme) });
if (!res.ok) {
  console.error(`✗ ${method} ${url} → ${res.status}: ${await res.text()}`);
  process.exit(1);
}

console.log(
  `✓ Universal Login themed from globals.css\n` +
  `  background ${T.background} · widget ${T.card} · button ${T.primary} · radius ${T.radius}px\n\n` +
  `  Check it: https://${DOMAIN}/authorize (or just sign out and back in)\n` +
  `  Then DELETE the "Khipu — Branding Setup" application.\n`,
);
