/* A route other than `api` has no place under the old (user, source) key; those rows are removed first. */
DROP TABLE IF EXISTS "consent_states" CASCADE;
DROP TABLE IF EXISTS "consents" CASCADE;
DELETE FROM "connections" WHERE "route" <> 'api';
DROP INDEX "connections_user_source_route";
CREATE UNIQUE INDEX "connections_user_source" ON "connections" USING btree ("user_id","source_id");
ALTER TABLE "connections" DROP COLUMN "key_created_at";
ALTER TABLE "connections" DROP COLUMN "key_type";
ALTER TABLE "connections" DROP COLUMN "key_algorithm";
ALTER TABLE "connections" DROP COLUMN "app_id";
ALTER TABLE "connections" DROP COLUMN "route";
