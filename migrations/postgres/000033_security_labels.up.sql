/* ---------------------------------------------------------------------------
   SECURITY LABELS (ADR-0041). One reader's name and class for a security. The
   SQLite file carries the argument.
--------------------------------------------------------------------------- */

CREATE TABLE "security_labels" (
	"user_id" text NOT NULL,
	"security_id" text NOT NULL,
	"name" text NOT NULL,
	"asset_class" text,
	CONSTRAINT "security_labels_user_id_security_id_pk" PRIMARY KEY("user_id","security_id")
);
ALTER TABLE "security_labels" ADD CONSTRAINT "security_labels_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "security_labels" ADD CONSTRAINT "security_labels_security_id_securities_id_fk" FOREIGN KEY ("security_id") REFERENCES "public"."securities"("id") ON DELETE cascade ON UPDATE no action;
