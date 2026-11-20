UPDATE `users` SET `auth0_sub` = (SELECT min(`auth0_sub`) FROM `user_identities` WHERE `user_id` = `users`.`id`);
DROP TABLE IF EXISTS `user_identities`;
