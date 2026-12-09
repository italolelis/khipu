/* ---------------------------------------------------------------------------
   The Tax pack's reader state (#46, ADR-0036): residence by Tax year, line
   ticks and Line overrides, document ticks and notes. No derived figure is
   stored; a Form input is recomputed from the transactions on every read.
--------------------------------------------------------------------------- */

CREATE TABLE "tax_residences" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"country" text NOT NULL,
	"changed_residence" boolean DEFAULT false NOT NULL
);
ALTER TABLE "tax_residences" ADD CONSTRAINT "tax_residences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "tax_residences_user_year" ON "tax_residences" USING btree ("user_id","year");

CREATE TABLE "tax_line_marks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"year" integer NOT NULL,
	"line_key" text NOT NULL,
	"entered" boolean DEFAULT false NOT NULL,
	"override" double precision
);
ALTER TABLE "tax_line_marks" ADD CONSTRAINT "tax_line_marks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "tax_line_marks_user_pack_line" ON "tax_line_marks" USING btree ("user_id","jurisdiction","year","line_key");

CREATE TABLE "tax_document_marks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"year" integer NOT NULL,
	"document_key" text NOT NULL,
	"gathered" boolean DEFAULT false NOT NULL,
	"note" text
);
ALTER TABLE "tax_document_marks" ADD CONSTRAINT "tax_document_marks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "tax_document_marks_user_pack_doc" ON "tax_document_marks" USING btree ("user_id","jurisdiction","year","document_key");
