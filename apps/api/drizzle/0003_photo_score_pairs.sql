-- Nothing has been merged in this database yet, so each score for a group is for the pair of reports.
CREATE TABLE `__new_image_scores` (
	`report_id` text NOT NULL,
	`other_id` text NOT NULL,
	`score` real NOT NULL,
	PRIMARY KEY(`report_id`, `other_id`),
	FOREIGN KEY (`report_id`) REFERENCES `reports`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`other_id`) REFERENCES `reports`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_image_scores` SELECT `report_id`, `group_id`, `score` FROM `image_scores`;--> statement-breakpoint
INSERT OR IGNORE INTO `__new_image_scores` SELECT `group_id`, `report_id`, `score` FROM `image_scores`;--> statement-breakpoint
DROP TABLE `image_scores`;--> statement-breakpoint
ALTER TABLE `__new_image_scores` RENAME TO `image_scores`;--> statement-breakpoint
CREATE INDEX `image_scores_other_id` ON `image_scores` (`other_id`);
