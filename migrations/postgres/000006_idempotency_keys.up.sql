/* ---------------------------------------------------------------------------
   Idempotency keys and the response each produced (ADR-0009). The SQLite copy
   carries the argument.
--------------------------------------------------------------------------- */

CREATE TABLE "idempotency_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"operation" text NOT NULL,
	"key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"response" text NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "idempotency_user_operation_key" ON "idempotency_keys" USING btree ("user_id","operation","key");
CREATE INDEX "idempotency_created" ON "idempotency_keys" USING btree ("user_id","created_at");
