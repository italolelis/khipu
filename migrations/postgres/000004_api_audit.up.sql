/* ---------------------------------------------------------------------------
   The audit log: one row per write an Operation made (ADR-0010 § Audit).
   The SQLite copy carries the argument.
--------------------------------------------------------------------------- */

CREATE TABLE "api_audit" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"actor" text NOT NULL,
	"actor_id" text,
	"operation" text NOT NULL,
	"target" text,
	"recorded_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "api_audit" ADD CONSTRAINT "api_audit_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "api_audit_user_time" ON "api_audit" USING btree ("user_id","recorded_at");
