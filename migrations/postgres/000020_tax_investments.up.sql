/* ---------------------------------------------------------------------------
   The Tax pack's investment facts (#47, ADR-0036).

   transactions: `tax_of` links a Tax at source row to the payment it was taken
   from (the payment's external id in the same account), `tax_country` is the
   levying country when the Source states it, and `paid_on` is the Security a
   dividend or distribution was paid on. accounts: the Source's `joint` and the
   reader's `ownership_share`. And `tax_classifications`, per reader.

   Nullable columns or constant defaults, so no table rewrite.
--------------------------------------------------------------------------- */

ALTER TABLE "transactions" ADD COLUMN "tax_of" text;
ALTER TABLE "transactions" ADD COLUMN "tax_country" text;
ALTER TABLE "transactions" ADD COLUMN "paid_on" text;

ALTER TABLE "accounts" ADD COLUMN "joint" boolean DEFAULT false NOT NULL;
ALTER TABLE "accounts" ADD COLUMN "ownership_share" double precision;

CREATE TABLE "tax_classifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"security_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"value" text NOT NULL,
	"provenance" text NOT NULL,
	"confirmed" boolean DEFAULT false NOT NULL,
	"citation" text,
	"set_at" text NOT NULL
);
ALTER TABLE "tax_classifications" ADD CONSTRAINT "tax_classifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "tax_classifications_user_security" ON "tax_classifications" USING btree ("user_id","security_id","jurisdiction");
