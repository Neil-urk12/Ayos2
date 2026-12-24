PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_duplicate_suggestions` (
	`report_id` text NOT NULL,
	`group_id` text NOT NULL,
	`decision` text NOT NULL,
	`unmerged` integer DEFAULT false NOT NULL,
	`image_similarity` real,
	`distance_metres` real,
	`time_gap_days` integer,
	`combined_score` real,
	`reviewed_by` text NOT NULL,
	`reviewed_at` integer NOT NULL,
	PRIMARY KEY(`report_id`, `group_id`),
	FOREIGN KEY (`reviewed_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "duplicate_suggestions_decision" CHECK("__new_duplicate_suggestions"."decision" in ('confirmed', 'rejected', 'recurrence'))
);
--> statement-breakpoint
INSERT INTO `__new_duplicate_suggestions`("report_id", "group_id", "decision", "unmerged", "image_similarity", "distance_metres", "time_gap_days", "combined_score", "reviewed_by", "reviewed_at") SELECT "report_id", "group_id", "decision", "unmerged", "image_similarity", "distance_metres", "time_gap_days", "combined_score", "reviewed_by", "reviewed_at" FROM `duplicate_suggestions`;--> statement-breakpoint
DROP TABLE `duplicate_suggestions`;--> statement-breakpoint
ALTER TABLE `__new_duplicate_suggestions` RENAME TO `duplicate_suggestions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;