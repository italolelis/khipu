/* ---------------------------------------------------------------------------
   TYPE-LEVEL TESTS: they run under `tsc` (CI's first step, and `next build`),
   not under node. khipu-private#239: "removing a handler for a spec operation fails the
   typecheck".

   Each `@ts-expect-error` is a promise that the line below it does NOT compile.
   If the types ever stop refusing it, `tsc` reports the directive itself as
   unused — so this file fails in the direction that matters, the day the guard
   quietly stops guarding. It is a `.check.ts`, not a `.test.ts`, because there
   is nothing to execute.
--------------------------------------------------------------------------- */
import { handlers } from "@/api/handlers";
import type { Handler, Handlers, OperationId } from "@/api/handler-types";

/* The real map covers every operation in the spec. */
export const complete: Handlers = handlers;

/* A spec operation with no handler does not compile. */
// @ts-expect-error getApiRoot has no handler
export const missing: Handlers = {};

/* A handler for an operation the spec does not have does not compile. */
export const extra: Handlers = {
  ...handlers,
  // @ts-expect-error there is no operation called deleteEverything
  deleteEverything: async () => ({ status: 200 }),
};

/* A handler may not answer a status the operation does not declare... */
// @ts-expect-error 418 is not a declared response of getApiRoot
export const wrongStatus: Handler<"getApiRoot"> = async () => ({ status: 418 });

/* ...nor a body that does not fit the schema of the status it chose. */
// @ts-expect-error `links` is required by ApiRoot
export const wrongBody: Handler<"getApiRoot"> = async () => ({ status: 200, body: { name: "x", version: "1" } });

/* The operation names are exactly the generated ones. */
export const ids: OperationId[] = ["getApiRoot"];
