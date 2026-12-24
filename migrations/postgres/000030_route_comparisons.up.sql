/* ---------------------------------------------------------------------------
   ROUTE COMPARISONS (#85, spec #73, ADR-0016 condition 2). The SQLite file
   carries the argument: one line per account, per day compared, per day synced.
--------------------------------------------------------------------------- */

CREATE TABLE "route_comparisons" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source_id" text NOT NULL,
	"account_id" text NOT NULL,
	"day" text NOT NULL,
	"compared_on" text NOT NULL,
	"compared_at" integer NOT NULL,
	"api_rows" integer NOT NULL,
	"api_sum" double precision NOT NULL,
	"aggregator_rows" integer NOT NULL,
	"aggregator_sum" double precision NOT NULL,
	"api_balance" double precision,
	"aggregator_balance" double precision
);
ALTER TABLE "route_comparisons" ADD CONSTRAINT "route_comparisons_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "route_comparisons" ADD CONSTRAINT "route_comparisons_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "route_comparisons_line" ON "route_comparisons" USING btree ("user_id","account_id","day","compared_on");
CREATE INDEX "route_comparisons_source_idx" ON "route_comparisons" USING btree ("user_id","source_id");
