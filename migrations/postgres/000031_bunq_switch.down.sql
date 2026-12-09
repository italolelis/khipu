ALTER TABLE "route_comparisons" DROP COLUMN "aggregator_internal";
ALTER TABLE "route_comparisons" DROP COLUMN "api_internal";
ALTER TABLE "connections" DROP COLUMN "rate_limited_at";
ALTER TABLE "connections" DROP COLUMN "cost_accepted_at";
ALTER TABLE "connections" DROP COLUMN "key_revoked_at";
ALTER TABLE "connections" DROP COLUMN "last_day";
