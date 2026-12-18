CREATE TABLE `attachment_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`r2_key` text NOT NULL,
	`upload_id` text NOT NULL,
	`filename` text NOT NULL,
	`bytes` integer NOT NULL,
	`alt` text,
	`uploaded_by_principal` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`claimed_at` integer,
	`verified_at` integer,
	`rejected_at` integer,
	`rejection` text,
	`expired_at` integer,
	`cleaned_at` integer,
	CONSTRAINT "attachment_uploads_bytes" CHECK("attachment_uploads"."bytes" > 0),
	CONSTRAINT "attachment_uploads_rejection" CHECK(("attachment_uploads"."rejected_at" IS NULL) = ("attachment_uploads"."rejection" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `attachment_uploads_expiry_idx` ON `attachment_uploads` (`verified_at`,`rejected_at`,`expired_at`,`expires_at`);--> statement-breakpoint
CREATE INDEX `attachment_uploads_cleanup_idx` ON `attachment_uploads` (`cleaned_at`,`rejected_at`,`expired_at`);