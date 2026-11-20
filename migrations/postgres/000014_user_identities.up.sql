/* ---------------------------------------------------------------------------
   One user, many sign-in Identities (khipu-private#304). `users.auth0_sub` could hold one
   provider subject; a user who signs in with a password and later with Google
   needs two. The subject moves to a table of its own, keyed by the subject, and
   `users.auth0_sub` is emptied so there is one source of truth, not two.

   `email_verified` is false for every backfilled row: nothing ever recorded
   whether the provider had verified it, and false is the answer that can never
   join a stranger. The next sign-in refreshes it from the provider's claims.
--------------------------------------------------------------------------- */

CREATE TABLE "user_identities" (
	"auth0_sub" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"email" text,
	"email_verified" boolean DEFAULT false NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "user_identities_user_idx" ON "user_identities" USING btree ("user_id");

INSERT INTO "user_identities" ("auth0_sub", "user_id", "email", "email_verified")
  SELECT "auth0_sub", "id", "email", false FROM "users" WHERE "auth0_sub" IS NOT NULL;

UPDATE "users" SET "auth0_sub" = NULL WHERE "auth0_sub" IS NOT NULL;
