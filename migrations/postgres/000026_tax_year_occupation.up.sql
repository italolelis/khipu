/* ---------------------------------------------------------------------------
   The occupation a Tax year was confirmed under (#61, ADR-0037). `tax_occupations`
   holds the year's own value, one row per year once the reader confirms it, and
   never moves when the profile's occupation does. `tax_filed_snapshots.occupation`
   keeps the one a Filed pack was prepared under.
--------------------------------------------------------------------------- */

CREATE TABLE "tax_occupations" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"occupation" text NOT NULL
);
ALTER TABLE "tax_occupations" ADD CONSTRAINT "tax_occupations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "tax_occupations_user_year" ON "tax_occupations" USING btree ("user_id","year");
ALTER TABLE "tax_filed_snapshots" ADD COLUMN "occupation" text;
