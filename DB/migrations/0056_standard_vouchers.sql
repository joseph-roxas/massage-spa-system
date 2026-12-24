-- A Standard Voucher card has no Service until it is sold, so service_id may be empty on both tables; SQLite needs them rebuilt.
-- Nothing references vouchers, and only vouchers references voucher_endorsements: both are copied first, then the old ones
-- are dropped, child first, so no row ever points at a missing one. Renaming also updates the new vouchers' reference.
CREATE TABLE `__new_voucher_endorsements` (
	`id` text PRIMARY KEY NOT NULL,
	`service_id` text,
	`from_no` integer NOT NULL,
	`to_no` integer NOT NULL,
	`endorsed_on` text NOT NULL,
	`note` text,
	`created_at` text NOT NULL,
	`created_by` text,
	`received_at` text,
	`received_by` text,
	`receive_note` text,
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`received_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `__new_voucher_endorsements`("id", "service_id", "from_no", "to_no", "endorsed_on", "note", "created_at", "created_by", "received_at", "received_by", "receive_note") SELECT "id", "service_id", "from_no", "to_no", "endorsed_on", "note", "created_at", "created_by", "received_at", "received_by", "receive_note" FROM `voucher_endorsements`;--> statement-breakpoint
CREATE TABLE `__new_vouchers` (
	`id` text PRIMARY KEY NOT NULL,
	`serial` text NOT NULL,
	`card_no` integer,
	`service_id` text,
	`is_standard` integer DEFAULT false NOT NULL,
	`voucher_sale_id` text,
	`endorsement_id` text,
	`is_free` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'unused' NOT NULL,
	`redeemed_sale_id` text,
	`redeemed_at` text,
	`imported` integer DEFAULT false NOT NULL,
	`imported_buyer` text,
	`imported_sold_on` text,
	`used_before_on` text,
	`used_before_note` text,
	`void_reason` text,
	`created_at` text NOT NULL,
	`created_by` text,
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`voucher_sale_id`) REFERENCES `voucher_sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`endorsement_id`) REFERENCES `__new_voucher_endorsements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`redeemed_sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `__new_vouchers`("id", "serial", "card_no", "service_id", "is_standard", "voucher_sale_id", "endorsement_id", "is_free", "status", "redeemed_sale_id", "redeemed_at", "imported", "imported_buyer", "imported_sold_on", "used_before_on", "used_before_note", "void_reason", "created_at", "created_by") SELECT "id", "serial", "card_no", "service_id", 0, "voucher_sale_id", "endorsement_id", "is_free", "status", "redeemed_sale_id", "redeemed_at", "imported", "imported_buyer", "imported_sold_on", "used_before_on", "used_before_note", "void_reason", "created_at", "created_by" FROM `vouchers`;--> statement-breakpoint
DROP TABLE `vouchers`;--> statement-breakpoint
DROP TABLE `voucher_endorsements`;--> statement-breakpoint
ALTER TABLE `__new_voucher_endorsements` RENAME TO `voucher_endorsements`;--> statement-breakpoint
ALTER TABLE `__new_vouchers` RENAME TO `vouchers`;--> statement-breakpoint
CREATE INDEX `voucher_endorsements_service_idx` ON `voucher_endorsements` (`service_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `vouchers_serial_unique` ON `vouchers` (`serial`);--> statement-breakpoint
CREATE INDEX `vouchers_sale_idx` ON `vouchers` (`voucher_sale_id`);--> statement-breakpoint
CREATE INDEX `vouchers_status_idx` ON `vouchers` (`status`);--> statement-breakpoint
INSERT INTO `pay_rules` (`key`, `value_json`, `updated_at`) VALUES ('standard_voucher', '{"prefix":"NTL-GV"}', '2026-12-24T00:00:00.000Z');--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0056_standard_vouchers' WHERE `key` = 'schema_version';
