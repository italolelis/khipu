/* ---------------------------------------------------------------------------
   APP SESSIONS (#189, ADR-0045): a native app signed in, one row a device.

     app_sessions         the device, when it signed in and was last used, its end
     app_session_codes    the 60-second, single-use codes of the sign-in handoff
     app_session_tokens   every token pair issued, so a reused one is recognised

   Hashes only: no code, access token or refresh token is stored. The schema's own
   comments carry the argument (`src/db/schema.ts` § appSessions).
   drizzle-kit's statements, copied in: `migrations:generate` refuses once the
   chain passes the baseline.
--------------------------------------------------------------------------- */

CREATE TABLE "app_session_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"app_session_id" text NOT NULL,
	"code_challenge" text NOT NULL,
	"device_name" text NOT NULL,
	"sign_in_mode" text NOT NULL,
	"signed_in_at" integer NOT NULL,
	"expires_at" integer NOT NULL,
	"used_at" integer
);
CREATE TABLE "app_session_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"app_session_id" text NOT NULL,
	"access_hash" text NOT NULL,
	"refresh_hash" text NOT NULL,
	"state" text NOT NULL,
	"access_expires_at" integer NOT NULL,
	"refresh_expires_at" integer NOT NULL
);
CREATE TABLE "app_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"device_name" text NOT NULL,
	"sign_in_mode" text NOT NULL,
	"signed_in_at" integer NOT NULL,
	"last_used_at" integer NOT NULL,
	"expires_at" integer NOT NULL,
	"ended_at" integer
);
ALTER TABLE "app_session_codes" ADD CONSTRAINT "app_session_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "app_session_tokens" ADD CONSTRAINT "app_session_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "app_session_tokens" ADD CONSTRAINT "app_session_tokens_app_session_id_app_sessions_id_fk" FOREIGN KEY ("app_session_id") REFERENCES "public"."app_sessions"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "app_sessions" ADD CONSTRAINT "app_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "app_session_codes_user" ON "app_session_codes" USING btree ("user_id");
CREATE UNIQUE INDEX "app_session_tokens_access" ON "app_session_tokens" USING btree ("access_hash");
CREATE UNIQUE INDEX "app_session_tokens_refresh" ON "app_session_tokens" USING btree ("refresh_hash");
CREATE INDEX "app_session_tokens_session" ON "app_session_tokens" USING btree ("app_session_id","state");
CREATE INDEX "app_session_tokens_user" ON "app_session_tokens" USING btree ("user_id");
CREATE INDEX "app_sessions_user" ON "app_sessions" USING btree ("user_id","signed_in_at");
