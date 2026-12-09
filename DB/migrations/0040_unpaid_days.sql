CREATE TABLE `unpaid_days` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_id` text NOT NULL,
	`day` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text,
	FOREIGN KEY (`staff_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `unpaid_days_staff_day_idx` ON `unpaid_days` (`staff_id`,`day`);--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0040_unpaid_days' WHERE `key` = 'schema_version';
