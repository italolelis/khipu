/* ---------------------------------------------------------------------------
   The financial health score's daily snapshots — the trend's history.
   The SQLite copy carries the argument; ADR-0008 is the rule that allows it.
--------------------------------------------------------------------------- */

CREATE TABLE "health_scores" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"day" text NOT NULL,
	"score" integer NOT NULL,
	"measurable" integer NOT NULL,
	"breakdown" text NOT NULL,
	"trigger" text NOT NULL,
	"recorded_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "health_scores" ADD CONSTRAINT "health_scores_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "health_scores_user_day" ON "health_scores" USING btree ("user_id","day");
