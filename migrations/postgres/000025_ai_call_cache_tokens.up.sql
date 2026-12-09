/* ---------------------------------------------------------------------------
   CACHE TOKENS ON `ai_calls` (#59, ADR-0037). The prompt tokens a provider
   served from its cache and the ones a call wrote to it, from OpenRouter's
   `usage.prompt_tokens_details`, so that "the prefix is cached" is a number
   read back from the spend meter and not an assumption about a prompt.
   NOT NULL DEFAULT 0: every call until now reported no cache, and a zero is
   the truth for them. Plain ADD COLUMNs with a constant default.
--------------------------------------------------------------------------- */

ALTER TABLE "ai_calls" ADD COLUMN "cached_tokens" integer DEFAULT 0 NOT NULL;
ALTER TABLE "ai_calls" ADD COLUMN "cache_write_tokens" integer DEFAULT 0 NOT NULL;
