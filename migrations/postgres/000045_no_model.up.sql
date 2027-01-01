/* ---------------------------------------------------------------------------
   KHIPU CALLS NO MODEL (#180, spec #170, ADR-0043). Every caller of the model
   client is gone, and so is the client, its settings and the key it ran on.
   Three things were stored for it, and this removes each:

     - `ai_calls`, the spend meter: one row per model call. Nothing writes it
       now and nothing reads it; no other table points at it.
     - the OpenRouter key, the `connections` row with `source_id` = `openrouter`.
       A credential nothing can use is a secret kept for no reason, so it is
       DELETED, not left behind: the Privacy page says so.
     - the model selection, the `ai.config` key in `app_settings`.

   NOT RESTORED BY THE DOWN MIGRATION: the key and the model selection are
   deleted for good, and the down migration recreates an empty `ai_calls` only.
   A reader who goes back to a release with a model enters their key again.

   drizzle-kit's DROP statement, copied in (`migrations:generate` refuses once
   the chain passes the baseline); the two DELETEs are data, which drizzle-kit
   does not write.
--------------------------------------------------------------------------- */

DROP TABLE "ai_calls" CASCADE;
DELETE FROM "connections" WHERE "source_id" = 'openrouter';
DELETE FROM "app_settings" WHERE "key" = 'ai.config';
