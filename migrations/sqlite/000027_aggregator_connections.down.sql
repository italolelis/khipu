/* Rows on any route but `api` have no place under the old (user, source) key, and
   would make recreating it fail on a database that holds two for one Source. They
   are removed; consents go with their Connection by the cascade. */
DROP TABLE IF EXISTS `consent_states`;
DROP TABLE IF EXISTS `consents`;
DELETE FROM `connections` WHERE `route` <> 'api';
DROP INDEX `connections_user_source_route`;
CREATE UNIQUE INDEX `connections_user_source` ON `connections` (`user_id`,`source_id`);
ALTER TABLE `connections` DROP COLUMN `key_created_at`;
ALTER TABLE `connections` DROP COLUMN `key_type`;
ALTER TABLE `connections` DROP COLUMN `key_algorithm`;
ALTER TABLE `connections` DROP COLUMN `app_id`;
ALTER TABLE `connections` DROP COLUMN `route`;
