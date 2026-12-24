DROP TABLE IF EXISTS "tax_classifications";
ALTER TABLE "accounts" DROP COLUMN IF EXISTS "ownership_share";
ALTER TABLE "accounts" DROP COLUMN IF EXISTS "joint";
ALTER TABLE "transactions" DROP COLUMN IF EXISTS "paid_on";
ALTER TABLE "transactions" DROP COLUMN IF EXISTS "tax_country";
ALTER TABLE "transactions" DROP COLUMN IF EXISTS "tax_of";
