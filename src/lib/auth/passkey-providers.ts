import LIST from "./passkey-providers.json";

/* ---------------------------------------------------------------------------
   WHICH APP HOLDS A PASSKEY, from the authenticator id it was made with (khipu-private#328).

   A passkey row used to say only "Passkey" and whatever name it was given — often
   a browser string — so a person could not tell which password manager held which
   one, and removing the right one was guesswork. Every WebAuthn credential carries
   an AAGUID naming the authenticator MODEL ("Google Password Manager", "1Password",
   "Windows Hello"), the identity provider returns it per passkey, and Google's
   passkey-management guidance names each row by it, with the app's icon
   (https://web.dev/articles/passkey-management).

   DISPLAY ONLY, NEVER A DECISION. Without attestation an AAGUID can be forged, and
   Apple and Android passkeys carried none as of 2024
   (https://web.dev/articles/webauthn-aaguid), so it labels a row and nothing else
   reads it. The all-zeros id means "not said" and names nothing.

   THE LIST IS A COMMITTED COPY of `aaguid.json` from
   https://github.com/passkeydeveloper/passkey-authenticator-aaguids — a community
   list kept "to assist with naming passkeys in end user passkey management
   interfaces", which is exactly this use, and which offers its icons "for use next
   to the friendly name". IT HAS NO LICENCE FILE, and the icons are the vendors'
   logos; the owner chose to bundle names and icons knowing that (2026-10-12), on
   the strength of that stated purpose. Use it for nothing else. It "could go away
   at any time", at which point upstream empties it, so it is COPIED rather than
   fetched: a retired list leaves this one working. `npm run passkeys:update`
   refreshes it, through `checkProviders` below.

   SERVER-SIDE ONLY. The file is about 380 KB, almost all of it icons. The Service
   resolves each of the reader's own passkeys and hands the browser only those
   names and icons, never the raw id. Not `server-only`, because the unit suite
   imports the Service that imports this; `passkey-providers.test.ts` walks every
   client file's imports, transitively, and refuses one that reaches it.

   AN ICON IS RENDERED AS AN <img>, never inlined into the page, so an SVG in the
   list cannot run anything; and only an SVG data URI is accepted at all, so a row
   can never make the browser fetch from a third party.
--------------------------------------------------------------------------- */

export type ProviderEntry = { name: string; icon_light?: string; icon_dark?: string };
export type ProviderList = Record<string, ProviderEntry>;

/** What a reader is shown: the app's name and, when the list has one, its icon for each theme. */
export type PasskeyProvider = { name: string; icon: { light: string; dark: string } | null };

/** The only icon form accepted: inline, so a row can never make the browser fetch a third party. */
const SVG_DATA_URI = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_SAID = "00000000-0000-0000-0000-000000000000";

const svg = (uri: string | undefined): string | null => (uri && SVG_DATA_URI.test(uri) ? uri : null);

export function passkeyProvider(
  aaguid: string | null | undefined, list: ProviderList = LIST as ProviderList,
): PasskeyProvider | null {
  const id = aaguid?.trim().toLowerCase();
  if (!id || id === NOT_SAID) return null;
  const entry = Object.hasOwn(list, id) ? list[id] : undefined;
  if (!entry?.name) return null;
  const light = svg(entry.icon_light), dark = svg(entry.icon_dark);
  const either = light ?? dark;
  /* One icon serves both themes when the list has only one. */
  return { name: entry.name, icon: either ? { light: light ?? either, dark: dark ?? either } : null };
}

/**
 * Every reason a list must not replace the committed one; empty means it may. Run
 * by `npm run passkeys:update` on what it fetched and by the unit suite on what is
 * committed, so the two cannot apply different rules.
 *
 * Strict on purpose: one malformed entry refuses the whole list, because a refresh
 * is read and committed by a person, and a list that changed shape is worth their
 * attention before any of it ships.
 */
export function checkProviders(data: unknown): string[] {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return ["the list is not a JSON object of id → entry"];
  }
  const entries = Object.entries(data as Record<string, unknown>);
  if (entries.length === 0) {
    return ["the list is empty, which is how upstream says it has been retired; keep the committed copy and read its README"];
  }
  const problems: string[] = [];
  for (const [id, entry] of entries) {
    if (!GUID.test(id)) problems.push(`${id}: not a lowercase GUID`);
    const e = entry as { name?: unknown; icon_light?: unknown; icon_dark?: unknown } | null;
    if (typeof e?.name !== "string" || !e.name.trim()) problems.push(`${id}: no name`);
    for (const key of ["icon_light", "icon_dark"] as const) {
      const icon = e?.[key];
      if (icon !== undefined && (typeof icon !== "string" || !SVG_DATA_URI.test(icon))) {
        problems.push(`${id}: ${key} is not an SVG data URI`);
      }
    }
  }
  return problems;
}
