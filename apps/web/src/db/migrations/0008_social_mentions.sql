CREATE TABLE `post_mentions` (
	`trip` text NOT NULL,
	`seq` integer NOT NULL,
	`thread_id` text NOT NULL,
	`no` integer NOT NULL,
	PRIMARY KEY(`trip`, `seq`),
	FOREIGN KEY (`thread_id`,`no`) REFERENCES `posts`(`thread_id`,`no`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `posts_created_idx` ON `posts` (`created_at`,`thread_id`,`deleted_at`);