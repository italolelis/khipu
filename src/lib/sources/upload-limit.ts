/* ---------------------------------------------------------------------------
   THE ONE UPLOAD LIMIT, for the API and the screen (khipu-private#249).

   A Statement is refused above this size by the Service (`stageImport`), which is
   what both the import screen and `POST /imports` call, so the two cannot
   disagree about what a file may weigh.

   `next.config.ts` IMPORTS THIS TOO, and that is the mismatch it repairs. Next
   caps a server action's body (`experimental.serverActions.bodySizeLimit`) and
   the cap was a hand-typed "8mb" while this module's predecessor said 10 MB: a
   9 MB file was refused by the framework, before any code of ours ran, with a
   framework error instead of the sentence this app wrote for it. The framework's
   limit is derived from this number now, plus `UPLOAD_ENVELOPE_BYTES` for the
   multipart framing and the form's other fields, which count against the same
   body. The app's own check stays the stricter one on the file, so it is the one
   that gets to explain itself.

   KEPT FREE OF IMPORTS, because `next.config.ts` evaluates it at build time and
   must not pull the application into the config.
--------------------------------------------------------------------------- */

/** The largest Statement accepted, in bytes. */
export const MAX_STATEMENT_BYTES = 10 * 1024 * 1024;

/** Room for multipart boundaries, field names and the `sourceId` field. */
export const UPLOAD_ENVELOPE_BYTES = 1024 * 1024;

/** What a request carrying a Statement may weigh in total. */
export const MAX_UPLOAD_BODY_BYTES = MAX_STATEMENT_BYTES + UPLOAD_ENVELOPE_BYTES;

export const describeLimit = (): string => `${MAX_STATEMENT_BYTES / (1024 * 1024)} MB`;
