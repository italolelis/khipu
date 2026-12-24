/* ---------------------------------------------------------------------------
   CONNECTIONS PER ROUTE, CONSENTS AND CONSENT STATES (#79, spec #73, ADR-0015,
   ADR-0016). The SQLite file carries the argument.

   `route` is NOT NULL DEFAULT 'api': every existing row was an API Connection.
   The unique index moves from (user, source) to (user, source, route).
--------------------------------------------------------------------------- */

ALTER TABLE "connections" ADD COLUMN "route" text DEFAULT 'api' NOT NULL;
ALTER TABLE "connections" ADD COLUMN "app_id" text;
ALTER TABLE "connections" ADD COLUMN "key_algorithm" text;
ALTER TABLE "connections" ADD COLUMN "key_type" text;
ALTER TABLE "connections" ADD COLUMN "key_created_at" integer;

DROP INDEX "connections_user_source";
CREATE UNIQUE INDEX "connections_user_source_route" ON "connections" USING btree ("user_id","source_id","route");

CREATE TABLE "consents" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"connection_id" integer NOT NULL,
	"session_id" text NOT NULL,
	"valid_until" integer NOT NULL,
	"accounts" text DEFAULT '[]' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "consents" ADD CONSTRAINT "consents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "consents" ADD CONSTRAINT "consents_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "consents_connection" ON "consents" USING btree ("connection_id");
CREATE INDEX "consents_user_idx" ON "consents" USING btree ("user_id");

CREATE TABLE "consent_states" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source_id" text NOT NULL,
	"expires_at" integer NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "consent_states" ADD CONSTRAINT "consent_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "consent_states_user_idx" ON "consent_states" USING btree ("user_id");
