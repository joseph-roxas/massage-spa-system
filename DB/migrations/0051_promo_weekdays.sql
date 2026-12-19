ALTER TABLE `promos` ADD `weekdays` text DEFAULT '[0,1,2,3,4,5,6]' NOT NULL;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0051_promo_weekdays' WHERE `key` = 'schema_version';
