/* ---------------------------------------------------------------------------
   Work expenses (#58, ADR-0037): the Transactions a reader confirmed they spent
   for their job, and the model's proposals about the rest, one row per
   Transaction in any state.
--------------------------------------------------------------------------- */

CREATE TABLE "work_expenses" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"transaction_id" integer NOT NULL,
	"year" integer NOT NULL,
	"state" text NOT NULL,
	"item_kind" text,
	"form_line" text,
	"work_share" double precision,
	"useful_life_years" integer,
	"author" text NOT NULL,
	"basis" text,
	"run_id" text,
	"set_at" text NOT NULL
);
ALTER TABLE "work_expenses" ADD CONSTRAINT "work_expenses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "work_expenses" ADD CONSTRAINT "work_expenses_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "work_expenses_user_transaction" ON "work_expenses" USING btree ("user_id","transaction_id");
CREATE INDEX "work_expenses_user_year_state" ON "work_expenses" USING btree ("user_id","year","state");
