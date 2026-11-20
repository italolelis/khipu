/* ---------------------------------------------------------------------------
   THE SPEC DOES THE ROUTING. ADR-0009.

   A request's path and method are matched against `paths` in the document, and
   what comes out is an operation. There is no route table anywhere else: Hono
   was rejected because its router would be a second list of routes to keep in
   sync with the spec, and one Next file per path because it would copy the spec's
   paths into the filesystem.

   WHAT IS MATCHED IS THE PATH RELATIVE TO `servers[0].url`, which is `/api`. A
   later `api.` host that strips the prefix in a reverse proxy still reaches this
   process on `/api/...`, so the prefix is always there to remove.

   A STATIC SEGMENT BEATS A TEMPLATED ONE. `/accounts/export` and
   `/accounts/{id}` can both be in the spec, and which one answers must not
   depend on the order they were written. Routes are sorted by how many of their
   segments are literal, most first.

   A TRAILING SLASH IS NOT A DIFFERENT PATH, but the document forbids one (Zalando
   136), so `/accounts/` is answered as `/accounts` rather than with a 404 that
   a client cannot tell from a typo.
--------------------------------------------------------------------------- */
import { METHODS, type Method, type OpenApiDocument, type OperationObject, type PathItem } from "./spec";

export type Route = {
  operationId: string;
  method: Method;
  template: string;
  operation: OperationObject;
  pathItem: PathItem;
  segments: string[];
};

export type Match =
  | { kind: "found"; route: Route; params: Record<string, string> }
  | { kind: "method-not-allowed"; allow: Method[] }
  | { kind: "not-found" };

export type Router = {
  routes: readonly Route[];
  basePath: string;
  match(method: string, pathname: string): Match;
  /** The route for an operation, which is how a test or the harness finds its schemas. */
  byId(operationId: string): Route | undefined;
};

/** `/api` from `/api` or `https://host/api`; `""` for `/`. */
function basePathOf(doc: OpenApiDocument): string {
  const raw = doc.servers?.[0]?.url ?? "/";
  const path = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? new URL(raw).pathname : raw;
  return path.replace(/\/+$/, "");
}

const PARAM = /^\{([^}]+)\}$/;

export function buildRouter(doc: OpenApiDocument): Router {
  const routes: Route[] = [];
  const ids = new Set<string>();

  for (const [template, pathItem] of Object.entries(doc.paths)) {
    for (const method of METHODS) {
      const operation = pathItem[method];
      if (!operation) continue;
      /* operationId IS THE OPERATION'S NAME and the handler map's key. Two the
         same would make one handler answer for both, and one missing would have no
         key at all; both are refused when the router is built, not at request time. */
      if (!operation.operationId) throw new Error(`${method.toUpperCase()} ${template} has no operationId.`);
      if (ids.has(operation.operationId)) throw new Error(`operationId ${operation.operationId} is used twice.`);
      ids.add(operation.operationId);
      routes.push({
        operationId: operation.operationId, method, template, operation, pathItem,
        segments: template.split("/").filter(Boolean),
      });
    }
  }

  const literal = (r: Route) => r.segments.filter((s) => !PARAM.test(s)).length;
  routes.sort((a, b) => literal(b) - literal(a));

  const basePath = basePathOf(doc);

  function match(method: string, pathname: string): Match {
    let rest = pathname;
    if (basePath) {
      if (rest !== basePath && !rest.startsWith(`${basePath}/`)) return { kind: "not-found" };
      rest = rest.slice(basePath.length);
    }
    const parts = rest.split("/").filter(Boolean);

    const allow: Method[] = [];
    for (const route of routes) {
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length && ok; i++) {
        const want = route.segments[i]!;
        const param = PARAM.exec(want);
        if (param) {
          try { params[param[1]!] = decodeURIComponent(parts[i]!); } catch { ok = false; }
        } else if (want !== parts[i]) ok = false;
      }
      if (!ok) continue;
      if (route.method === method.toLowerCase()) return { kind: "found", route, params };
      allow.push(route.method);
    }
    return allow.length ? { kind: "method-not-allowed", allow } : { kind: "not-found" };
  }

  return { routes, basePath, match, byId: (id) => routes.find((r) => r.operationId === id) };
}
