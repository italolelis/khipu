/* ---------------------------------------------------------------------------
   READING A REQUEST BODY WITH A LIMIT ON IT, WHILE IT IS READ.

   `request.formData()` and `request.text()` buffer the whole body before returning, so
   a check made on what they return (the Service's 10 MB test on a Statement) comes
   after the memory is spent, once for the body and again for each copy a handler makes.
   A caller with any valid token could therefore make the shared process hold a body of
   any size. Next applies `serverActions.bodySizeLimit` to server actions only; a route
   handler gets nothing.

   TWO CHECKS, because each alone has a hole. The declared `Content-Length` refuses an
   honest oversized upload before a byte is read. A counting reader refuses a body that
   lies about its length, or has none (chunked), the moment the running total passes the
   limit, and cancels the stream so the rest is never pulled.

   THE LIMIT IS PER OPERATION, decided by the dispatcher: a Statement upload gets the
   upload limit (`upload-limit.ts`, the one number the screen and the Service share) and
   everything else gets `MAX_JSON_BODY_BYTES`. The error is `payload-too-large` (413) in
   the API's own Problem shape, and carries the limit, never the size sent.
--------------------------------------------------------------------------- */
import { ApiProblem } from "./problem";

/** What a JSON body may weigh. The largest real request here is a list of a few hundred ids. */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;

const tooLarge = (limit: number) =>
  new ApiProblem("payload-too-large",
    `The request body is larger than this operation accepts (${limit} bytes).`);

/** The body's bytes, or a 413 `ApiProblem` as soon as they pass `limit`. */
export async function readBody(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await request.body?.cancel().catch(() => undefined);
    throw tooLarge(limit);
  }
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(limit);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
