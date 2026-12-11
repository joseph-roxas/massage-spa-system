ALTER TABLE `bookings` ADD `cancel_checked_at` text;--> statement-breakpoint
CREATE INDEX `bookings_cancel_check_idx` ON `bookings` (`status`,`cancel_checked_at`);--> statement-breakpoint
UPDATE `bookings` SET `cancel_checked_at` = `created_at` WHERE `status` = 'cancelled';--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0043_added_service_cancels' WHERE `key` = 'schema_version';
