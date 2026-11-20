/* ---------------------------------------------------------------------------
   Staged Imports: a Statement received and previewed, not yet applied, with its
   bytes (khipu-private#249). The SQLite copy carries the argument.
--------------------------------------------------------------------------- */

CREATE TABLE "staged_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"file_name" text NOT NULL,
	"source_id" text NOT NULL,
	"bytes" bytea NOT NULL,
	"preview" text NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"expires_at" integer NOT NULL
);
ALTER TABLE "staged_imports" ADD CONSTRAINT "staged_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "staged_imports_user_expires" ON "staged_imports" USING btree ("user_id","expires_at");
