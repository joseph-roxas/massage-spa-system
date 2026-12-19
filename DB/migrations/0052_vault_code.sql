CREATE TABLE `vault_code` (
	`id` integer PRIMARY KEY NOT NULL,
	`cipher` text NOT NULL,
	`iv` text NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text
);--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0052_vault_code' WHERE `key` = 'schema_version';
