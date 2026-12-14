ALTER TABLE `branding` ADD `signatory_name` text;--> statement-breakpoint
ALTER TABLE `branding` ADD `signatory_title` text;--> statement-breakpoint
ALTER TABLE `certificates` ADD `scan_url` text;--> statement-breakpoint
ALTER TABLE `staff` ADD `resigned_on` text;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0046_staff_printouts' WHERE `key` = 'schema_version';
