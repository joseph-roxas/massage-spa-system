CREATE TABLE `stock_returns` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`qty` integer NOT NULL,
	`reason` text NOT NULL,
	`sent_on` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text,
	`received_qty` integer,
	`received_at` text,
	`received_by` text,
	`receive_note` text,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`received_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `stock_returns_item_idx` ON `stock_returns` (`item_id`);--> statement-breakpoint
CREATE INDEX `stock_returns_pending_idx` ON `stock_returns` (`received_at`);--> statement-breakpoint
-- Consumables count as used once the shop receives them. What is still counted at the shop, because Use was
-- never pressed, is marked used today (the Business Day turns at 6am in Manila, 2 hours ahead of UTC).
INSERT INTO `stock_outs` (`id`, `item_id`, `qty`, `kind`, `location`, `date`, `note`, `created_at`)
SELECT 'use-0054-' || s.`id`, s.`id`, s.`shop`, 'use', 'shop', date('now', '+2 hours'), 'Marked used when the Use button was removed', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
	SELECT i.`id`,
		(SELECT coalesce(sum(x.`qty`), 0) FROM `stock_ins` x WHERE x.`item_id` = i.`id` AND x.`location` = 'shop')
		+ (SELECT coalesce(sum(t.`received_qty`), 0) FROM `turnovers` t WHERE t.`item_id` = i.`id`)
		- (SELECT coalesce(sum(o.`qty`), 0) FROM `stock_outs` o WHERE o.`item_id` = i.`id` AND o.`location` = 'shop') AS `shop`
	FROM `items` i
	WHERE i.`kind` = 'consumable'
) s
WHERE s.`shop` > 0;--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0054_stock_returns' WHERE `key` = 'schema_version';
