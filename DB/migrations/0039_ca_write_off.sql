ALTER TABLE `ca_ledger` ADD `note` text;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0039_ca_write_off' WHERE `key` = 'schema_version';
