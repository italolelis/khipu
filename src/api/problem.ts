/* ---------------------------------------------------------------------------
   PROBLEM JSON, THE ONLY SHAPE AN ERROR LEAVES THE API IN. RFC 9457, Zalando 176.

   `type` IS THE CONTRACT; `title` AND `detail` ARE PROSE. A client branches on
   the URI, so a URI is never renamed or reused for a different failure once it
   has shipped — a new kind of failure gets a new slug. They are absolute because
   a relative reference resolves against whatever host the request arrived on,
   and a client that stores `type` would then store a different string per proxy.
   The slugs are listed in the spec (`ProblemType`) and `PROBLEMS` here is the
   other half of that list; `dispatch.test.ts` asserts each is documented.

   AN ERROR IS THROWN, NOT RETURNED. A handler says `throw new ApiProblem(...)`
   and the dispatcher renders it, so there is one place that sets the content
   type, the `Cache-Control`, and the rule that a 500 never carries the cause.
--------------------------------------------------------------------------- */
import type { components } from "./generated/openapi";

export const PROBLEM_BASE = "https://khipu.money/problems/";

/** Every kind of failure the API can name, by slug, with its status and title. */
export const PROBLEMS = {
  "not-found": { status: 404, title: "No such resource" },
  "method-not-allowed": { status: 405, title: "Method not allowed" },
  "invalid-request": { status: 400, title: "The request breaks the contract" },
  "payload-too-large": { status: 413, title: "The request body is too large" },
  "unsupported-media-type": { status: 415, title: "Unsupported media type" },
  "unauthenticated": { status: 401, title: "Authentication required" },
  "forbidden": { status: 403, title: "Not permitted" },
  "refused": { status: 422, title: "The operation declined the request" },
  "idempotency-key-reused": { status: 422, title: "The Idempotency-Key was used for a different request" },
  "idempotency-in-flight": { status: 409, title: "A request with this Idempotency-Key is still being processed" },
  "already-running": { status: 409, title: "That is already running" },
  "upstream-unavailable": { status: 502, title: "A feed this operation reads did not answer" },
  /* #152 Wrapped: three failures an agent must tell apart (user story 71). */
  "wrapped-not-open": { status: 404, title: "This year has no Wrapped yet" },
  "not-wrapped": { status: 404, title: "This year is not wrapped yet" },
  "already-wrapped": { status: 409, title: "This year is wrapped already" },
  /* #192: the app starts the Consent again on this one, and on no other refusal of it. */
  "bank-consent-state-invalid": { status: 422, title: "This bank permission link is no longer valid" },
  "internal-error": { status: 500, title: "Something went wrong on our side" },
} as const;

export type ProblemSlug = keyof typeof PROBLEMS;
export type ProblemBody = components["schemas"]["Problem"];

export class ApiProblem extends Error {
  constructor(
    readonly slug: ProblemSlug,
    detail?: string,
    readonly extras: {
      errors?: components["schemas"]["ProblemError"][];
      headers?: Record<string, string>;
      /** On a 403: the Permission the token lacks, so a client need not parse `detail` (khipu-private#270). */
      requiredPermission?: string;
    } = {},
  ) {
    super(detail ?? PROBLEMS[slug].title);
    this.detail = detail;
  }
  readonly detail: string | undefined;
}

/** The headers every API response carries, success or failure. */
export const BASE_HEADERS = {
  /* An authenticated response must not be kept by a shared cache. A handler may
     loosen this for a public document; it is never absent. */
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

export function problemResponse(problem: ApiProblem, instance: string): Response {
  const { status, title } = PROBLEMS[problem.slug];
  const body: ProblemBody = {
    type: `${PROBLEM_BASE}${problem.slug}`,
    title,
    status,
    ...(problem.detail ? { detail: problem.detail } : {}),
    instance,
    ...(problem.extras.errors ? { errors: problem.extras.errors } : {}),
    ...(problem.extras.requiredPermission ? { required_permission: problem.extras.requiredPermission } : {}),
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      "content-type": "application/problem+json",
      ...problem.extras.headers,
    },
  });
}
