CREATE TABLE `sweep_marks` (
	`name` text PRIMARY KEY NOT NULL,
	`last_key` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `posts_body_r2_key_idx` ON `posts` (`body_r2_key`) WHERE "posts"."body_r2_key" IS NOT NULL;