/* ---------------------------------------------------------------------------
   The reverse of 000039: the table as #58 created it, empty. The rows it held are
   not restored; a backup taken before the upgrade is the only copy
   (docs/self-hosting/backups.md). drizzle-kit's statements, copied in.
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
