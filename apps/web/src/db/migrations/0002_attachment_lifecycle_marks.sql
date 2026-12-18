ALTER TABLE `attachments` ADD `swept_at` integer;--> statement-breakpoint
ALTER TABLE `attachments` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `attachments` ADD `object_deleted_at` integer;--> statement-breakpoint
CREATE INDEX `attachments_object_idx` ON `attachments` (`object_deleted_at`,`swept_at`,`deleted_at`);--> statement-breakpoint
ALTER TABLE `threads` ADD `purged_at` integer;