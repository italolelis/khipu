/* ---------------------------------------------------------------------------
   WRAPPED SNAPSHOTS (#152, ADR-0042). One reader's Wrapped year, written once by
   Wrap. The SQLite file carries the argument.
--------------------------------------------------------------------------- */

CREATE TABLE "wrapped_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"cutoff" text NOT NULL,
	"generated_at" integer NOT NULL,
	"facts_version" integer NOT NULL,
	"design_version" text NOT NULL,
	"benchmarks" text NOT NULL,
	"inputs_hash" text NOT NULL,
	"facts" text NOT NULL,
	"sync_failures" text NOT NULL
);
ALTER TABLE "wrapped_snapshots" ADD CONSTRAINT "wrapped_snapshots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "wrapped_snapshots_user_year" ON "wrapped_snapshots" USING btree ("user_id","year");
