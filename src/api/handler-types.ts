/* ---------------------------------------------------------------------------
   THE HANDLER MAP'S TYPE, DERIVED FROM THE GENERATED ONES. ADR-0009.

   `Handlers` has one key per `operationId` in the spec — `keyof operations` —
   and each handler's arguments and reply are that operation's own types. So:

     - a spec operation with no handler is a COMPILE error at the object that
       says `satisfies Handlers` (`handlers/index.ts`), not a 404 in production;
     - a handler for an operation the spec does not have is a compile error too
       (an excess property), which is the other direction of the same drift;
     - a handler that returns a status the operation does not declare, or a body
       that does not fit that status's schema, is a compile error in the handler.

   `src/api/__tests__/handler-types.test-d.ts` pins the first two with
   `@ts-expect-error`, so the day this stops being true `tsc` says so.

   THE ARGUMENTS ARE ALREADY VALIDATED. `path`, `query` and `body` have been
   checked against the spec and coerced (`limit=50` is the number 50) by the time
   a handler runs; a handler never validates its own input.

   `ctx` IS `null` ONLY FOR AN OPERATION THE SPEC MARKS `security: []`. Everything
   else is authenticated before dispatch (`authenticate.ts`), so a handler that
   needs a context calls `need(ctx)`, which throws if there is none — a handler
   reaching data without an Actor is a bug in the spec, not a case to handle.
--------------------------------------------------------------------------- */
import type { Ctx } from "@/services/operation";
import type { operations } from "./generated/openapi";

export type OperationId = keyof operations;

/** `never` (an operation with none of that kind) becomes an empty record, not a type that rejects every access. */
type OrEmpty<T> = [T] extends [never] ? Record<string, never> : T;

type ParamsOf<K extends OperationId, W extends "path" | "query" | "header"> =
  OrEmpty<NonNullable<operations[K]["parameters"][W]>>;

type BodyOf<K extends OperationId> =
  operations[K] extends { requestBody: infer B }
    ? Exclude<B, undefined> extends { content: infer C } ? C[keyof C] : undefined
    : undefined;

export type HandlerArgs<K extends OperationId> = {
  request: Request;
  ctx: Ctx | null;
  path: ParamsOf<K, "path">;
  query: ParamsOf<K, "query">;
  headers: ParamsOf<K, "header">;
  body: BodyOf<K>;
};

type ResponsesOf<K extends OperationId> = operations[K]["responses"];

/** What a handler may return: one arm per declared numeric status, with that status's body. */
export type Reply<K extends OperationId> = {
  [S in keyof ResponsesOf<K> & number]: ResponsesOf<K>[S] extends { content: infer C }
    ? { status: S; body: C[keyof C]; headers?: Record<string, string> }
    : { status: S; body?: undefined; headers?: Record<string, string> };
}[keyof ResponsesOf<K> & number];

export type Handler<K extends OperationId> = (args: HandlerArgs<K>) => Promise<Reply<K>>;

export type Handlers = { [K in OperationId]: Handler<K> };

/** The context of an authenticated operation. Throws when there is none, which is a bug. */
export function need(ctx: Ctx | null): Ctx {
  if (!ctx) throw new Error("This handler needs an authenticated context, and the spec marks its operation public.");
  return ctx;
}
