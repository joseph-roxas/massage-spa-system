CREATE TABLE `on_call_differences` (
	`staff_id` text NOT NULL,
	`business_day` text NOT NULL,
	`amount` integer NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`staff_id`, `business_day`),
	FOREIGN KEY (`staff_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `cash_outs` ADD `for_day` text;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0050_on_call_differences' WHERE `key` = 'schema_version';
