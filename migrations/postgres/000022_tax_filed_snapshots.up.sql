/* ---------------------------------------------------------------------------
   Filed snapshots for the Tax pack (#51, ADR-0008): the Form inputs as they stood
   the day a pack was marked Filed, so a later import that moves a figure can show
   as changed since filing. A history the inputs cannot give back.
--------------------------------------------------------------------------- */

CREATE TABLE "tax_filed_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"year" integer NOT NULL,
	"filed_on" text NOT NULL,
	"inputs" text NOT NULL
);
ALTER TABLE "tax_filed_snapshots" ADD CONSTRAINT "tax_filed_snapshots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "tax_filed_snapshots_user_pack" ON "tax_filed_snapshots" USING btree ("user_id","jurisdiction","year");
