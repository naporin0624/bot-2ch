CREATE TABLE `thread_branches` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`source_thread_id` text NOT NULL,
	`source_no` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `thread_branches_source_idx` ON `thread_branches` (`source_thread_id`,`source_no`,`thread_id`);