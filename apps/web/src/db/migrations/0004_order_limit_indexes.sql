DROP INDEX `threads_board_bump_idx`;--> statement-breakpoint
DROP INDEX `threads_board_new_idx`;--> statement-breakpoint
CREATE INDEX `threads_board_bump_idx` ON `threads` (`board_slug`,`last_posted_at`,`id`);--> statement-breakpoint
CREATE INDEX `threads_board_new_idx` ON `threads` (`board_slug`,`created_at`,`id`);--> statement-breakpoint
ALTER TABLE `boards` ADD `last_posted_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `boards_new_idx` ON `boards` (`created_at`,`slug`);--> statement-breakpoint
CREATE INDEX `boards_bump_idx` ON `boards` (`last_posted_at`,`slug`);--> statement-breakpoint
CREATE INDEX `posts_author_trip_idx` ON `posts` (`author_trip`,`seq`) WHERE "posts"."author_trip" IS NOT NULL;