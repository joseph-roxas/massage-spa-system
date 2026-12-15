CREATE TABLE `agencies` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`purpose` text,
	`contact_person` text,
	`address` text,
	`phones` text,
	`availability` text,
	`notes` text,
	`emergency` integer DEFAULT false NOT NULL,
	`checked_on` text,
	`checked_by` text,
	`created_at` text NOT NULL,
	`created_by` text,
	FOREIGN KEY (`checked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `guests` ADD `address` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `contact_person` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `address` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `availability` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `notes` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `sells_items` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `staff` ADD `contact_number` text;--> statement-breakpoint
ALTER TABLE `staff` ADD `emergency_name` text;--> statement-breakpoint
ALTER TABLE `staff` ADD `emergency_relationship` text;--> statement-breakpoint
ALTER TABLE `staff` ADD `emergency_number` text;--> statement-breakpoint
ALTER TABLE `staff` ADD `leave_reason` text;--> statement-breakpoint
ALTER TABLE `staff` ADD `leave_note` text;--> statement-breakpoint
-- Public numbers found online in December 2026; none has been called yet, so checked_on stays empty.
INSERT INTO `agencies` (`id`, `name`, `purpose`, `address`, `phones`, `availability`, `notes`, `created_at`) VALUES
('agency-national-911', 'Emergency: national hotline', 'Any emergency: police, fire or ambulance', NULL, '911', '24/7', 'For real emergencies only: never call it to test it.', '2026-12-15T00:00:00.000Z'),
('agency-talisay-rescue', 'Talisay Rescue (city disaster office)', 'Accidents, medical emergencies, floods and earthquakes', 'City Hall, Talisay City', '(032) 407-5928, 0917-811-4078, 0999-969-5555, 0925-496-0273', NULL, NULL, '2026-12-15T00:00:00.000Z'),
('agency-police', 'Talisay City Police', 'Theft, threats, unruly guests', 'Talisay City', '(032) 273-5929, (032) 273-3636, (032) 273-4480', NULL, 'In order: Tabunok, Poblacion and City Hall stations.', '2026-12-15T00:00:00.000Z'),
('agency-fire', 'Bureau of Fire Protection, Talisay', 'Fire; fire safety inspection for the business permit', 'Talisay City', '(032) 272-8277, (032) 491-5517, (032) 273-0893', NULL, 'First number is City Hall; the other two are Poblacion.', '2026-12-15T00:00:00.000Z'),
('agency-hospital', 'Cebu South Medical Center (was Talisay District Hospital)', 'An injured or ill guest or staff member', 'San Isidro, Talisay City', '(032) 265-5986, (032) 273-3713, (032) 272-0081', NULL, 'The last two are older numbers.', '2026-12-15T00:00:00.000Z'),
('agency-city-health', 'City Health Office, Talisay', 'Sanitary permit, staff health certificates', 'Talisay City', '(032) 272-2623', NULL, 'From a map listing, not the city itself: check this one first.', '2026-12-15T00:00:00.000Z'),
('agency-bplo', 'Business Permits and Licensing Office (BPLO)', 'Mayor’s permit and its yearly renewal', 'City Hall, Lawaan II, Talisay City', '(032) 268-2091', NULL, 'Email: licensingtalisaycity.cebu@gmail.com', '2026-12-15T00:00:00.000Z'),
('agency-bir', 'BIR Revenue District Office 83', 'Taxes, official receipts', 'KC Square, National Highway, Lawaan I, Talisay City', '(032) 272-7768, (032) 272-8091', NULL, 'The second number is from the city’s directory.', '2026-12-15T00:00:00.000Z'),
('agency-sss', 'SSS Talisay', 'SSS contributions, loans and benefits', 'Gaisano Grand Fiesta Mall, Tabunok, Talisay City', '(032) 520-7234, (032) 520-6458', NULL, 'Listings disagree on the number.', '2026-12-15T00:00:00.000Z'),
('agency-philhealth', 'PhilHealth, Cebu City office', 'PhilHealth contributions and benefits', 'Golden Peak Hotel, N. Escario Street, Cebu City', '(032) 233-3287', NULL, 'No Talisay office was found.', '2026-12-15T00:00:00.000Z'),
('agency-pagibig', 'Pag-IBIG Fund, Talisay', 'Pag-IBIG contributions and loans', 'Gaisano Capital SRP, San Roque, Talisay City', '(032) 512-0177', NULL, NULL, '2026-12-15T00:00:00.000Z'),
('agency-dole', 'DOLE Tri-City Field Office', 'Labor questions and disputes', NULL, '(032) 234-3317, 0961-696-5058', NULL, 'Email: ro7_tricity@dole.gov.ph', '2026-12-15T00:00:00.000Z'),
('agency-doh', 'DOH Central Visayas', 'Massage therapist licences', 'Osmeña Boulevard, Cebu City', '(032) 253-6355', NULL, NULL, '2026-12-15T00:00:00.000Z'),
('agency-tesda', 'TESDA Cebu Provincial Office', 'NC-II certificates and training', 'Salinas Drive, Lahug, Cebu City', '(032) 415-1518, (032) 412-7157', NULL, 'Email: region7.cebu@tesda.gov.ph', '2026-12-15T00:00:00.000Z'),
('agency-dti', 'DTI Negosyo Center, Talisay', 'Business name, help for small businesses', 'City Hall, Talisay City', '0919-068-9869, 1384', NULL, '1384 is DTI’s national hotline (1-DTI).', '2026-12-15T00:00:00.000Z'),
('agency-visayan-electric', 'Visayan Electric (utility)', 'Brownouts and electric bills', 'South Extension Office, Tabunok, Talisay City', '(032) 230-8326, 0919-056-8326', '24/7 hotline', NULL, '2026-12-15T00:00:00.000Z'),
('agency-mcwd', 'MCWD (water utility)', 'No water, leaks and water bills', 'Magallanes corner Lapu-Lapu Streets, Cebu City', '(032) 254-8434', NULL, NULL, '2026-12-15T00:00:00.000Z');--> statement-breakpoint
UPDATE `agencies` SET `emergency` = 1 WHERE `id` IN ('agency-national-911', 'agency-talisay-rescue', 'agency-police', 'agency-fire', 'agency-hospital');--> statement-breakpoint
UPDATE `app_meta` SET `value` = '0047_staff_leaving_phonebook' WHERE `key` = 'schema_version';
