DROP TABLE IF EXISTS `tax_classifications`;
ALTER TABLE `accounts` DROP COLUMN `ownership_share`;
ALTER TABLE `accounts` DROP COLUMN `joint`;
ALTER TABLE `transactions` DROP COLUMN `paid_on`;
ALTER TABLE `transactions` DROP COLUMN `tax_country`;
ALTER TABLE `transactions` DROP COLUMN `tax_of`;
