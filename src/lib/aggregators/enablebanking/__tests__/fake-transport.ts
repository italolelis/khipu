import type { Transport, TransportRequest } from "../client";

/* ---------------------------------------------------------------------------
   A scripted stand-in for the network: Seam 2 (spec #73 § Testing Decisions).

   Each route is matched on method and path; its responses are served in order,
   the last repeating. Every request is recorded so a test can assert what was
   SENT (a header, a continuation key) without reaching into the client. No test
   in this folder opens a socket: the client's only way out is the transport it
   is handed.
--------------------------------------------------------------------------- */

export type Scripted = { status: number; body: unknown };

export function fakeTransport(routes: Record<string, Scripted[]>) {
  const sent: TransportRequest[] = [];
  const served = new Map<string, number>();
  const transport: Transport = async (req) => {
    sent.push(req);
    const path = new URL(req.url).pathname;
    const key = `${req.method} ${path}`;
    const script = routes[key];
    if (!script) throw new Error(`fake transport: nothing scripted for ${key}`);
    const i = served.get(key) ?? 0;
    served.set(key, i + 1);
    const r = script[Math.min(i, script.length - 1)];
    return { status: r.status, body: typeof r.body === "string" ? r.body : JSON.stringify(r.body) };
  };
  return { transport, sent };
}

export const queryOf = (req: TransportRequest) => Object.fromEntries(new URL(req.url).searchParams);
