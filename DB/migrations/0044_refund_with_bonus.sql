-- Nothing references deduction_refunds, so it can be rebuilt; D1 defers foreign key checks to the end instead of turning them off.
PRAGMA defer_foreign_keys = true;--> statement-breakpoint
CREATE TABLE `__new_deduction_refunds` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_id` text NOT NULL,
	`week_start` text,
	`bonus_year` integer,
	`note` text,
	`sss` integer NOT NULL,
	`phic` integer NOT NULL,
	`pagibig` integer NOT NULL,
	`applied` integer NOT NULL,
	`cash` integer NOT NULL,
	`adjustment_id` text,
	`created_at` text NOT NULL,
	`created_by` text,
	FOREIGN KEY (`staff_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`adjustment_id`) REFERENCES `payroll_adjustments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_deduction_refunds`("id", "staff_id", "week_start", "bonus_year", "note", "sss", "phic", "pagibig", "applied", "cash", "adjustment_id", "created_at", "created_by") SELECT "id", "staff_id", "week_start", NULL, NULL, "sss", "phic", "pagibig", "applied", "cash", "adjustment_id", "created_at", "created_by" FROM `deduction_refunds`;--> statement-breakpoint
DROP TABLE `deduction_refunds`;--> statement-breakpoint
ALTER TABLE `__new_deduction_refunds` RENAME TO `deduction_refunds`;--> statement-breakpoint
CREATE UNIQUE INDEX `deduction_refunds_staff_id_unique` ON `deduction_refunds` (`staff_id`);--> statement-breakpoint
ALTER TABLE `bonuses` ADD `refund` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0044_refund_with_bonus' WHERE `key` = 'schema_version';
