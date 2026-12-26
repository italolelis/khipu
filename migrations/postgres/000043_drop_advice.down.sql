/* ---------------------------------------------------------------------------
   The reverse of 000043: the table as the baseline created it, empty. The advice
   it cached is not restored; it was a cache, and nothing regenerates it now.
   drizzle-kit's statements, copied in.
--------------------------------------------------------------------------- */

CREATE TABLE "advice" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"scope" text NOT NULL,
	"payload" text NOT NULL,
	"inputs_hash" text NOT NULL,
	"model" text,
	"cost_usd" double precision,
	"generated_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "advice" ADD CONSTRAINT "advice_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "advice_user_scope" ON "advice" USING btree ("user_id","scope");
