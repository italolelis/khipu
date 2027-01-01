/* ---------------------------------------------------------------------------
   PRECOMPUTED RESULTS AND THEIR INPUT COUNTERS (ADR-0050, #130). The SQLite
   file carries the argument; these statements are drizzle-kit's output from
   `schema.pg.ts`, copied.
--------------------------------------------------------------------------- */

CREATE TABLE "precomputed_counters" (
	"holder" text NOT NULL,
	"name" text NOT NULL,
	"value" integer NOT NULL,
	CONSTRAINT "precomputed_counters_holder_name_pk" PRIMARY KEY("holder","name")
);

CREATE TABLE "precomputed_results" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"params" text NOT NULL,
	"valuation_day" text NOT NULL,
	"version" integer NOT NULL,
	"counters" text NOT NULL,
	"result" text NOT NULL,
	"recorded_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	CONSTRAINT "precomputed_results_user_id_kind_params_pk" PRIMARY KEY("user_id","kind","params")
);

ALTER TABLE "precomputed_results" ADD CONSTRAINT "precomputed_results_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
