/* ---------------------------------------------------------------------------
   `getApiRoot` — the first operation, and the template for the rest.

   A handler is the API ADAPTER's half of an Operation: it maps the validated
   wire input to the Service's input, calls the Service with `need(ctx)`, and maps
   the domain result to the wire shape (snake_case, ADR-0009). This one calls no
   Service, because the root is not data: it describes the API and has no Scope.
   Its operationId is still its name in the spec and the key in `handlers/index.ts`.

   THE LINKS ARE PATHS ON THE HOST THE REQUEST CAME TO, derived from the path it
   arrived on. A fixed `/api/docs` would be wrong the day a proxy serves this on
   its own host and strips the prefix; `new URL(request.url).pathname` is `/api`
   one way and `/` the other, and the links follow.

   IT IS PUBLIC, so it says what the server is and nothing about how it is set up:
   no sign-in mode, no reader, no configuration value. `server_version` is the
   release, from `package.json`, which the release commit bumps; `version` stays
   the contract's.
--------------------------------------------------------------------------- */
import pkg from "../../../package.json";
import { capabilitiesOf, loadSpec } from "../spec";
import type { Handler } from "../handler-types";

export const getApiRoot: Handler<"getApiRoot"> = async ({ request }) => {
  const prefix = new URL(request.url).pathname.replace(/\/+$/, "");
  return {
    status: 200,
    body: {
      name: "Khipu API",
      version: loadSpec().info.version,
      server_version: pkg.version,
      capabilities: capabilitiesOf(loadSpec()),
      links: [
        { rel: "self", href: prefix || "/" },
        { rel: "docs", href: `${prefix}/docs` },
        { rel: "spec", href: `${prefix}/openapi.yaml` },
      ],
    },
  };
};
