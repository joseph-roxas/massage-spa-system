CREATE TABLE `guests_not_same` (
	`guest_a` text NOT NULL,
	`guest_b` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text,
	PRIMARY KEY(`guest_a`, `guest_b`),
	FOREIGN KEY (`guest_a`) REFERENCES `guests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`guest_b`) REFERENCES `guests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `guests_not_same_b_idx` ON `guests_not_same` (`guest_b`);--> statement-breakpoint
-- Merges made before now left the duplicate's Home Services and Unpaid Cancellation behind: move them to the kept record.
-- First, a record merged into one that was itself merged later points straight at the last one.
WITH RECURSIVE `chain`(`id`, `target`) AS (
	SELECT `id`, `merged_into` FROM `guests` WHERE `merged_into` IS NOT NULL
	UNION
	SELECT c.`id`, g.`merged_into` FROM `chain` c JOIN `guests` g ON g.`id` = c.`target` WHERE g.`merged_into` IS NOT NULL
)
UPDATE `guests` SET `merged_into` = coalesce(
	(SELECT c.`target` FROM `chain` c JOIN `guests` g ON g.`id` = c.`target` WHERE c.`id` = `guests`.`id` AND g.`merged_into` IS NULL),
	`merged_into`
) WHERE `merged_into` IS NOT NULL;--> statement-breakpoint
UPDATE `home_trips` SET `guest_id` = (SELECT g.`merged_into` FROM `guests` g WHERE g.`id` = `home_trips`.`guest_id`)
WHERE `guest_id` IN (SELECT `id` FROM `guests` WHERE `merged_into` IS NOT NULL);--> statement-breakpoint
UPDATE `guests` SET
	`unpaid_flag_note` = (SELECT d.`unpaid_flag_note` FROM `guests` d WHERE d.`merged_into` = `guests`.`id` AND d.`unpaid_flag_at` IS NOT NULL ORDER BY d.`unpaid_flag_at` DESC LIMIT 1),
	`unpaid_flag_at` = (SELECT max(d.`unpaid_flag_at`) FROM `guests` d WHERE d.`merged_into` = `guests`.`id`)
WHERE `merged_into` IS NULL AND `unpaid_flag_at` IS NULL
	AND `id` IN (SELECT `merged_into` FROM `guests` WHERE `merged_into` IS NOT NULL AND `unpaid_flag_at` IS NOT NULL);--> statement-breakpoint
UPDATE `guests` SET `unpaid_flag_at` = NULL, `unpaid_flag_note` = NULL WHERE `merged_into` IS NOT NULL;
