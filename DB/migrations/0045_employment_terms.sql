CREATE TABLE `employment_terms` (
	`id` text PRIMARY KEY NOT NULL,
	`staff_id` text NOT NULL,
	`kind` text NOT NULL,
	`starts_on` text NOT NULL,
	`ends_on` text,
	`therapist_class` text,
	`is_on_call` integer DEFAULT false NOT NULL,
	`relief_pay` text,
	`daily_rate` integer,
	`ca_repayment` integer DEFAULT 50000 NOT NULL,
	`contribution_base` integer,
	`not_enrolled` integer DEFAULT false NOT NULL,
	`gov_sss` integer DEFAULT 0 NOT NULL,
	`gov_phic` integer DEFAULT 0 NOT NULL,
	`gov_pagibig` integer DEFAULT 0 NOT NULL,
	`note` text,
	`created_at` text NOT NULL,
	`created_by` text,
	FOREIGN KEY (`staff_id`) REFERENCES `staff`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `employment_terms_staff_start_idx` ON `employment_terms` (`staff_id`,`starts_on`);--> statement-breakpoint
-- Everyone starts with one open term from their current role and pay terms (ADR 0011). The first term also stands for every earlier date.
INSERT INTO `employment_terms` (`id`, `staff_id`, `kind`, `starts_on`, `ends_on`, `therapist_class`, `is_on_call`, `relief_pay`, `daily_rate`, `ca_repayment`, `contribution_base`, `not_enrolled`, `gov_sss`, `gov_phic`, `gov_pagibig`, `note`, `created_at`, `created_by`)
SELECT lower(hex(randomblob(16))), `id`, `kind`, coalesce(`hire_date`, substr(`created_at`, 1, 10)), NULL, `therapist_class`, `is_on_call`, `relief_pay`, `daily_rate`, `ca_repayment`, `contribution_base`, `not_enrolled`, `gov_sss`, `gov_phic`, `gov_pagibig`, NULL, `created_at`, NULL FROM `staff`;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0045_employment_terms' WHERE `key` = 'schema_version';
