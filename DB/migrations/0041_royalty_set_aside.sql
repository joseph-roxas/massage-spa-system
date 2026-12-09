ALTER TABLE `royalty_statements` ADD `set_aside` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0041_royalty_set_aside' WHERE `key` = 'schema_version';
