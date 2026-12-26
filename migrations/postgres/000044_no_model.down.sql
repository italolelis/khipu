/* ---------------------------------------------------------------------------
   The reverse of 000044: `ai_calls` as the baseline and 000025 left it, empty.
   The deleted OpenRouter key and model selection are NOT restored; see the up
   migration. drizzle-kit's statements, copied in.
--------------------------------------------------------------------------- */

CREATE TABLE "ai_calls" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"task" text NOT NULL,
	"model" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"ran_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"cached_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL
);
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
