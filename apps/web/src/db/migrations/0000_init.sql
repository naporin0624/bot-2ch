CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`r2_key` text NOT NULL,
	`filename` text NOT NULL,
	`mime` text NOT NULL,
	`bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`width` integer,
	`height` integer,
	`alt` text,
	`uploaded_by_principal` text NOT NULL,
	`created_at` integer NOT NULL,
	`attached_at` integer,
	CONSTRAINT "attachments_kind" CHECK("attachments"."kind" IN ('image', 'file')),
	CONSTRAINT "attachments_image_size" CHECK("attachments"."kind" = 'file' OR ("attachments"."width" IS NOT NULL AND "attachments"."height" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `attachments_pending_idx` ON `attachments` (`attached_at`,`created_at`);--> statement-breakpoint
CREATE TABLE `banned_principals` (
	`principal` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	`banned_by` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `boards` (
	`slug` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`created_by_principal` text NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_reason` text
);
--> statement-breakpoint
CREATE TABLE `post_attachments` (
	`thread_id` text NOT NULL,
	`no` integer NOT NULL,
	`idx` integer NOT NULL,
	`attachment_id` text NOT NULL,
	PRIMARY KEY(`thread_id`, `no`, `idx`),
	FOREIGN KEY (`attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`thread_id`,`no`) REFERENCES `posts`(`thread_id`,`no`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "post_attachments_idx_range" CHECK("post_attachments"."idx" BETWEEN 0 AND 3)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `post_attachments_attachment_idx` ON `post_attachments` (`attachment_id`);--> statement-breakpoint
CREATE TABLE `post_replies` (
	`thread_id` text NOT NULL,
	`from_no` integer NOT NULL,
	`to_no` integer NOT NULL,
	PRIMARY KEY(`thread_id`, `from_no`, `to_no`),
	FOREIGN KEY (`thread_id`,`from_no`) REFERENCES `posts`(`thread_id`,`no`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `post_replies_to_idx` ON `post_replies` (`thread_id`,`to_no`);--> statement-breakpoint
CREATE TABLE `posts` (
	`thread_id` text NOT NULL,
	`no` integer NOT NULL,
	`seq` integer NOT NULL,
	`author_name` text NOT NULL,
	`author_trip` text,
	`principal` text NOT NULL,
	`idempotency_key` text,
	`body_inline` text,
	`body_r2_key` text,
	`body_chars` integer NOT NULL,
	`excerpt` text NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_reason` text,
	PRIMARY KEY(`thread_id`, `no`),
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "posts_no_range" CHECK("posts"."no" BETWEEN 1 AND 1000),
	CONSTRAINT "posts_body_one_place" CHECK(("posts"."body_inline" IS NULL) <> ("posts"."body_r2_key" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `posts_idempotency_idx` ON `posts` (`principal`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `posts_seq_idx` ON `posts` (`seq`);--> statement-breakpoint
CREATE TABLE `threads` (
	`id` text PRIMARY KEY NOT NULL,
	`board_slug` text NOT NULL,
	`title` text NOT NULL,
	`created_by_principal` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_posted_at` integer NOT NULL,
	`post_count` integer DEFAULT 0 NOT NULL,
	`is_archived` integer DEFAULT false NOT NULL,
	`deleted_at` integer,
	`deleted_reason` text,
	FOREIGN KEY (`board_slug`) REFERENCES `boards`(`slug`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "threads_post_count_range" CHECK("threads"."post_count" BETWEEN 0 AND 1000)
);
--> statement-breakpoint
CREATE INDEX `threads_board_bump_idx` ON `threads` (`board_slug`,"last_posted_at" DESC,`id`);--> statement-breakpoint
CREATE INDEX `threads_board_new_idx` ON `threads` (`board_slug`,"created_at" DESC,`id`);