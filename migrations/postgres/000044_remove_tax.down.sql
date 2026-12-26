/* Put the Tax pack's tables and `meta`'s three columns back, empty, as 000019,
   000022 and 000026 made them: drizzle-kit's statements from diffing the schemas
   the other way. The rows are not restored. */

CREATE TABLE "tax_document_marks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"year" integer NOT NULL,
	"document_key" text NOT NULL,
	"gathered" boolean DEFAULT false NOT NULL,
	"note" text
);

CREATE TABLE "tax_filed_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"year" integer NOT NULL,
	"filed_on" text NOT NULL,
	"inputs" text NOT NULL,
	"occupation" text
);

CREATE TABLE "tax_line_marks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"year" integer NOT NULL,
	"line_key" text NOT NULL,
	"entered" boolean DEFAULT false NOT NULL,
	"override" double precision
);

CREATE TABLE "tax_occupations" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"occupation" text NOT NULL
);

CREATE TABLE "tax_residences" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"country" text NOT NULL,
	"changed_residence" boolean DEFAULT false NOT NULL
);

ALTER TABLE "meta" ADD COLUMN "marginal_rate" double precision;
ALTER TABLE "meta" ADD COLUMN "marginal_rate_source" text DEFAULT 'derived' NOT NULL;
ALTER TABLE "meta" ADD COLUMN "tax_inputs" text;
ALTER TABLE "tax_document_marks" ADD CONSTRAINT "tax_document_marks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "tax_filed_snapshots" ADD CONSTRAINT "tax_filed_snapshots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "tax_line_marks" ADD CONSTRAINT "tax_line_marks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "tax_occupations" ADD CONSTRAINT "tax_occupations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "tax_residences" ADD CONSTRAINT "tax_residences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "tax_document_marks_user_pack_doc" ON "tax_document_marks" USING btree ("user_id","jurisdiction","year","document_key");
CREATE UNIQUE INDEX "tax_filed_snapshots_user_pack" ON "tax_filed_snapshots" USING btree ("user_id","jurisdiction","year");
CREATE UNIQUE INDEX "tax_line_marks_user_pack_line" ON "tax_line_marks" USING btree ("user_id","jurisdiction","year","line_key");
CREATE UNIQUE INDEX "tax_occupations_user_year" ON "tax_occupations" USING btree ("user_id","year");
CREATE UNIQUE INDEX "tax_residences_user_year" ON "tax_residences" USING btree ("user_id","year");
