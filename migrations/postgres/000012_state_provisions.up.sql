/* ---------------------------------------------------------------------------
   State provision (khipu-private#63): income the state will pay from a date, with no pot
   behind it. A table of its own, with no value or balance column, so nothing
   that sums balances can ever pick it up.
--------------------------------------------------------------------------- */

CREATE TABLE "state_provisions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"amount" double precision NOT NULL,
	"period" text NOT NULL,
	"starts_on" text NOT NULL,
	"currency" text NOT NULL,
	"note" text
);
ALTER TABLE "state_provisions" ADD CONSTRAINT "state_provisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
