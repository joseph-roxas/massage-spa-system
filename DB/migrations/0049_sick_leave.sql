ALTER TABLE `leave_requests` ADD `for_illness` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `leave_requests` SET `kind` = 'incentive' WHERE `kind` = 'paid';--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0049_sick_leave' WHERE `key` = 'schema_version';
