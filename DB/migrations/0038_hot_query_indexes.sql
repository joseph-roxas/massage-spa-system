CREATE INDEX `bookings_status_idx` ON `bookings` (`status`,`scheduled_at`);--> statement-breakpoint
CREATE INDEX `bookings_late_idx` ON `bookings` (`entered_late`,`late_checked_at`);--> statement-breakpoint
CREATE INDEX `dtr_open_idx` ON `dtr` (`clock_out`,`business_day`);--> statement-breakpoint
CREATE INDEX `dtr_review_idx` ON `dtr` (`reviewed_at`);--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0038_hot_query_indexes' WHERE `key` = 'schema_version';
