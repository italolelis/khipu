/* ---------------------------------------------------------------------------
   WHICH HOST AND ORIGIN A SINGLE-USER KHIPU ANSWERS TO (X-b0ab212816).

   Single-user mode has no login: whoever's request arrives is the one stored user. The
   protection the deploy docs name is "bind to loopback", and a browser walks around it. A
   page on the web holds a hostname it controls, re-points that name at 127.0.0.1 (DNS
   rebinding), and from then on its script is SAME-ORIGIN with Khipu as far as the browser
   knows: it reads the dashboard and posts server actions, and Next's own action check passes
   because Origin and Host are both the attacker's name. Nothing on the wire differs from the
   owner's own request except that name, so the name is what is checked.

   EXPECTED: `localhost`, `127.0.0.1`, `::1`, the host of APP_BASE_URL, and whatever
   KHIPU_ALLOWED_HOSTS lists (comma-separated, hostnames or host:port, the port ignored).
   Ports are ignored on purpose: a rebinding page controls the name, not which port is open.

   AN ORIGIN IS CHECKED WHEN PRESENT, "null" INCLUDED, and an X-Forwarded-Host must be
   expected AND Host must be: after a rebind the page is same-origin and may send that
   header itself, so "the forwarded one is fine" cannot excuse the real one.

   NOT APPLIED to the other modes (a session decides there) or to /live, /ready and /api (a
   probe has no name worth checking, and the API takes bearer tokens only).
--------------------------------------------------------------------------- */

import type { AuthEnvironment } from "@/lib/auth/config";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

export type RequestOrigin = {
  host?: string | null;
  forwardedHost?: string | null;
  origin?: string | null;
};

/** The hostname of a Host header or an allow-list entry: lowercase, no port; null when it is not one. */
function hostnameOf(value: string): string | null {
  try {
    const { hostname } = new URL(`http://${value.trim()}`);
    return hostname === "" ? null : hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function allowedHostnames(env: AuthEnvironment): Set<string> {
  const allowed = new Set(LOOPBACK);
  const base = env.APP_BASE_URL?.trim();
  if (base) {
    try { allowed.add(new URL(base).hostname.toLowerCase()); } catch { /* an unparseable URL adds nothing */ }
  }
  for (const entry of (env.KHIPU_ALLOWED_HOSTS ?? "").split(",")) {
    const name = entry.trim() ? hostnameOf(entry) : null;
    if (name) allowed.add(name);
  }
  return allowed;
}

/** Why the request must be refused, said so the operator can fix it, or null when it is expected. */
export function hostRefusal(request: RequestOrigin, env: AuthEnvironment): string | null {
  const allowed = allowedHostnames(env);
  const unexpected = (what: string, shown: string | null | undefined) =>
    `Khipu refused this request: ${what} "${(shown ?? "").slice(0, 100)}" is not an address this instance expects. ` +
    "If it is yours, add it to KHIPU_ALLOWED_HOSTS (comma-separated, for example KHIPU_ALLOWED_HOSTS=khipu.lan) " +
    "or set APP_BASE_URL.";

  /* No Host at all is refused: a request that names nothing cannot be shown to name us. */
  const named: Array<[string, string | null | undefined]> = [["the host", request.host]];
  if (request.forwardedHost) named.push(["the forwarded host", request.forwardedHost]);
  for (const [what, value] of named) {
    const name = hostnameOf(value?.split(",")[0] ?? "");
    if (name === null || !allowed.has(name)) return unexpected(what, value);
  }
  if (request.origin !== undefined && request.origin !== null) {
    let name: string | null = null;
    try { name = new URL(request.origin).hostname.toLowerCase(); } catch { /* "null" and junk are refused below */ }
    if (name === null || !allowed.has(name)) return unexpected("the origin", request.origin);
  }
  return null;
}
