ALTER TABLE `users` ADD `username` text;--> statement-breakpoint
UPDATE `users` SET `username` = (
  SELECT x.base || CASE WHEN x.n > 1 THEN '-' || x.n ELSE '' END
  FROM (
    SELECT id, base, row_number() OVER (PARTITION BY base ORDER BY created_at, id) AS n
    FROM (SELECT id, created_at, lower(replace(replace(replace(replace(trim(first_name), ' ', '-'), '''', ''), '.', ''), ',', '')) || '-' || lower(replace(replace(replace(replace(trim(last_name), ' ', '-'), '''', ''), '.', ''), ',', '')) AS base FROM `users`)
  ) x
  WHERE x.id = `users`.`id`
);--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0042_usernames' WHERE `key` = 'schema_version';