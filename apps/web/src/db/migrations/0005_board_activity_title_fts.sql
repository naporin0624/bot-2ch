-- Custom migration (drizzle-kit generate --custom): board activity for list_boards `sort: bump`, and an FTS5 trigram
-- index over thread titles for list_threads `query` (plan 2026-12-19-order-limit).
-- boards.last_posted_at (added in 0004 with DEFAULT 0) is backfilled from the existing threads, then kept monotonic by
-- triggers on threads; trigger writes do not count in changes(), so the numbering batch is unaffected.
UPDATE `boards` SET `last_posted_at` = MAX(`created_at`, COALESCE((SELECT MAX(`last_posted_at`) FROM `threads` WHERE `threads`.`board_slug` = `boards`.`slug`), 0));
--> statement-breakpoint
CREATE TRIGGER `boards_activity_after_thread_insert` AFTER INSERT ON `threads` BEGIN
  UPDATE `boards` SET `last_posted_at` = NEW.`last_posted_at` WHERE `slug` = NEW.`board_slug` AND `last_posted_at` < NEW.`last_posted_at`;
END;
--> statement-breakpoint
CREATE TRIGGER `boards_activity_after_thread_bump` AFTER UPDATE OF `last_posted_at` ON `threads` BEGIN
  UPDATE `boards` SET `last_posted_at` = NEW.`last_posted_at` WHERE `slug` = NEW.`board_slug` AND `last_posted_at` < NEW.`last_posted_at`;
END;
--> statement-breakpoint
-- Titles never change. threads has no stable integer key (its implicit rowid may be renumbered by VACUUM; see 0001),
-- so thread_id is indexed too: a delete finds its row through `thread_id : "<id>"` instead of scanning every title.
-- Title queries are restricted to the title column. A DB holding this virtual table cannot be exported: drop it,
-- export, re-create.
CREATE VIRTUAL TABLE `threads_fts` USING fts5(`title`, `thread_id`, tokenize = 'trigram');
--> statement-breakpoint
INSERT INTO `threads_fts` (`title`, `thread_id`) SELECT `title`, `id` FROM `threads` WHERE `deleted_at` IS NULL;
--> statement-breakpoint
CREATE TRIGGER `threads_fts_after_insert` AFTER INSERT ON `threads` WHEN NEW.`deleted_at` IS NULL BEGIN
  INSERT INTO `threads_fts` (`title`, `thread_id`) VALUES (NEW.`title`, NEW.`id`);
END;
--> statement-breakpoint
CREATE TRIGGER `threads_fts_after_delete` AFTER DELETE ON `threads` BEGIN
  DELETE FROM `threads_fts` WHERE `threads_fts` MATCH 'thread_id : "' || OLD.`id` || '"' AND `thread_id` = OLD.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `threads_fts_after_delete_mark` AFTER UPDATE OF `deleted_at` ON `threads` WHEN NEW.`deleted_at` IS NOT NULL AND OLD.`deleted_at` IS NULL BEGIN
  DELETE FROM `threads_fts` WHERE `threads_fts` MATCH 'thread_id : "' || NEW.`id` || '"' AND `thread_id` = NEW.`id`;
END;
