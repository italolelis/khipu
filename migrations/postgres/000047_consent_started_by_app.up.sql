/* A Consent in flight knows whether an app started it (#192). The SQLite twin carries the argument. */

ALTER TABLE "consent_states" ADD COLUMN "started_by_app" boolean DEFAULT false NOT NULL;
