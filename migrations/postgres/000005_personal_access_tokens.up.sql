/* ---------------------------------------------------------------------------
   Personal Access Tokens (ADR-0010): the SHA-256 of the secret, never the
   secret. The SQLite copy carries the argument.
--------------------------------------------------------------------------- */

CREATE TABLE "personal_access_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"permissions" text NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"expires_at" integer NOT NULL,
	"last_used_at" integer,
	"revoked_at" integer
);
ALTER TABLE "personal_access_tokens" ADD CONSTRAINT "personal_access_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "pat_token_hash" ON "personal_access_tokens" USING btree ("token_hash");
CREATE INDEX "pat_user" ON "personal_access_tokens" USING btree ("user_id","created_at");
