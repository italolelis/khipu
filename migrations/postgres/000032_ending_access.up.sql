/* ---------------------------------------------------------------------------
   ENDING ACCESS ENDS IT (ADR-0040). The SQLite file carries the argument for each.
--------------------------------------------------------------------------- */

ALTER TABLE "users" ADD COLUMN "sessions_valid_after" integer;

CREATE TABLE "removed_identities" (
	"user_id" text NOT NULL,
	"auth0_sub" text NOT NULL,
	"removed_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	CONSTRAINT "removed_identities_user_id_auth0_sub_pk" PRIMARY KEY("user_id","auth0_sub")
);
ALTER TABLE "removed_identities" ADD CONSTRAINT "removed_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
