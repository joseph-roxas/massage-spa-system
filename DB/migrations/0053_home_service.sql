CREATE TABLE `home_trip_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`trip_id` text NOT NULL,
	`guest_name` text NOT NULL,
	`service_id` text NOT NULL,
	`therapist_id` text NOT NULL,
	`extra_steps` integer DEFAULT 0 NOT NULL,
	`top_up_part` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`trip_id`) REFERENCES `home_trips`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`therapist_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `home_trip_lines_trip_idx` ON `home_trip_lines` (`trip_id`);--> statement-breakpoint
CREATE TABLE `home_trip_staff` (
	`trip_id` text NOT NULL,
	`staff_id` text NOT NULL,
	`left_at` text NOT NULL,
	`back_at` text,
	PRIMARY KEY(`trip_id`, `staff_id`),
	FOREIGN KEY (`trip_id`) REFERENCES `home_trips`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`staff_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `home_trip_staff_staff_idx` ON `home_trip_staff` (`staff_id`);--> statement-breakpoint
CREATE TABLE `home_trips` (
	`id` text PRIMARY KEY NOT NULL,
	`business_day` text NOT NULL,
	`status` text DEFAULT 'booked' NOT NULL,
	`scheduled_at` text NOT NULL,
	`guest_id` text,
	`contact_name` text NOT NULL,
	`contact_phone` text NOT NULL,
	`address` text NOT NULL,
	`notes` text,
	`left_at` text,
	`back_at` text,
	`fare_given` integer DEFAULT 0 NOT NULL,
	`fare_back` integer DEFAULT 0 NOT NULL,
	`commute` integer DEFAULT 0 NOT NULL,
	`commute_cash` integer DEFAULT 0 NOT NULL,
	`commute_gcash` integer DEFAULT 0 NOT NULL,
	`commute_gcash_ref` text,
	`booklet_invoice_no` text,
	`checked_out_at` text,
	`cancel_reason` text,
	`unpaid_reason` text,
	`created_at` text NOT NULL,
	`created_by` text,
	FOREIGN KEY (`guest_id`) REFERENCES `guests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `home_trips_day_idx` ON `home_trips` (`business_day`,`status`);--> statement-breakpoint
CREATE INDEX `home_trips_status_idx` ON `home_trips` (`status`);--> statement-breakpoint
CREATE INDEX `home_trips_guest_idx` ON `home_trips` (`guest_id`);--> statement-breakpoint
ALTER TABLE `bookings` ADD `home_trip_id` text;--> statement-breakpoint
ALTER TABLE `cash_transfers` ADD `home_trip_id` text;--> statement-breakpoint
ALTER TABLE `guests` ADD `unpaid_flag_at` text;--> statement-breakpoint
ALTER TABLE `guests` ADD `unpaid_flag_note` text;--> statement-breakpoint
ALTER TABLE `sales` ADD `home_trip_id` text;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0053_home_service' WHERE `key` = 'schema_version';
