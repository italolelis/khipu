ALTER TABLE "employers" ADD COLUMN "news_checked_at" text;
ALTER TABLE "employers" ADD COLUMN "watch_news" boolean DEFAULT false NOT NULL;
CREATE TABLE "financing_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"employer_id" integer NOT NULL,
	"event" text NOT NULL,
	"on" text NOT NULL,
	"url" text NOT NULL,
	"source" text NOT NULL,
	"valuation" double precision,
	"valuation_currency" text,
	"found_at" text NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
ALTER TABLE "financing_events" ADD CONSTRAINT "financing_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "financing_events" ADD CONSTRAINT "financing_events_employer_id_employers_id_fk" FOREIGN KEY ("employer_id") REFERENCES "public"."employers"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "financing_events_url" ON "financing_events" USING btree ("user_id","employer_id","url");
