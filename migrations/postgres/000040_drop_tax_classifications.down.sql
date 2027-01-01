/* Put `tax_classifications` back, empty, as 000020 made it: drizzle-kit's
   statements from diffing the schemas the other way. The rows are not restored. */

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
