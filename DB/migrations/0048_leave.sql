CREATE TABLE `leave_payouts` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_id` text NOT NULL,
	`year` integer NOT NULL,
	`earned` integer NOT NULL,
	`unused` integer NOT NULL,
	`daily_rate` integer NOT NULL,
	`amount` integer NOT NULL,
	`week_start` text NOT NULL,
	`adjustment_id` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text,
	FOREIGN KEY (`staff_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`adjustment_id`) REFERENCES `payroll_adjustments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `leave_payouts_staff_idx` ON `leave_payouts` (`staff_id`,`year`);--> statement-breakpoint
CREATE TABLE `leave_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_id` text NOT NULL,
	`day` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`reason` text NOT NULL,
	`pay_week_start` text,
	`filed_at` text NOT NULL,
	`filed_by` text,
	`decided_at` text,
	`decided_by` text,
	`decision_note` text,
	FOREIGN KEY (`staff_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`filed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `leave_requests_staff_day_idx` ON `leave_requests` (`staff_id`,`day`) WHERE status in ('pending', 'approved');--> statement-breakpoint
CREATE INDEX `leave_requests_status_idx` ON `leave_requests` (`status`);--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0048_leave' WHERE `key` = 'schema_version';
