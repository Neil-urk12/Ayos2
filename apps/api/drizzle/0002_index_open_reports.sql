DROP INDEX `reports_status`;--> statement-breakpoint
CREATE INDEX `reports_status_merged_into` ON `reports` (`status`,`merged_into`);