/* ---------------------------------------------------------------------------
   The tables #173 dropped, recreated empty: their rows do not come back. The
   statements are drizzle-kit's, from the reverse diff.
--------------------------------------------------------------------------- */

CREATE TABLE "goal_funding" (
	"user_id" text NOT NULL,
	"goal_id" text NOT NULL,
	"account_id" text NOT NULL,
	CONSTRAINT "goal_funding_goal_id_account_id_pk" PRIMARY KEY("goal_id","account_id")
);
CREATE TABLE "goals" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"target" double precision NOT NULL,
	"target_date" text,
	"note" text,
	"purpose" text
);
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
ALTER TABLE "goal_funding" ADD CONSTRAINT "goal_funding_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "goal_funding" ADD CONSTRAINT "goal_funding_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "goal_funding" ADD CONSTRAINT "goal_funding_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "goals" ADD CONSTRAINT "goals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "state_provisions" ADD CONSTRAINT "state_provisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "goal_funding_account" ON "goal_funding" USING btree ("user_id","account_id");
