-- Custom migration (drizzle-kit generate --custom): FTS5 trigram index over posts (design spec §6).
-- Indexed text: the first 8192 characters of an inline body, or the excerpt when the body lives in R2.
-- The FTS rowid is posts.seq (stable and unique); the implicit posts rowid may be renumbered by VACUUM.
-- A post leaves the index when it, its thread or its board is soft-deleted.
-- A DB holding this virtual table cannot be exported: drop it, export, re-create.
CREATE VIRTUAL TABLE `posts_fts` USING fts5(`text`, `thread_id` UNINDEXED, `no` UNINDEXED, `board_slug` UNINDEXED, tokenize = 'trigram');
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_insert` AFTER INSERT ON `posts` BEGIN
  INSERT INTO `posts_fts` (`rowid`, `text`, `thread_id`, `no`, `board_slug`)
  VALUES (NEW.`seq`, COALESCE(substr(NEW.`body_inline`, 1, 8192), NEW.`excerpt`), NEW.`thread_id`, NEW.`no`, (SELECT `board_slug` FROM `threads` WHERE `id` = NEW.`thread_id`));
END;
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_delete` AFTER DELETE ON `posts` BEGIN
  DELETE FROM `posts_fts` WHERE `rowid` = OLD.`seq`;
END;
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_delete_mark` AFTER UPDATE OF `deleted_at` ON `posts` WHEN NEW.`deleted_at` IS NOT NULL AND OLD.`deleted_at` IS NULL BEGIN
  DELETE FROM `posts_fts` WHERE `rowid` = NEW.`seq`;
END;
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_thread_delete_mark` AFTER UPDATE OF `deleted_at` ON `threads` WHEN NEW.`deleted_at` IS NOT NULL AND OLD.`deleted_at` IS NULL BEGIN
  DELETE FROM `posts_fts` WHERE `rowid` IN (SELECT `seq` FROM `posts` WHERE `thread_id` = NEW.`id`);
END;
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_board_delete_mark` AFTER UPDATE OF `deleted_at` ON `boards` WHEN NEW.`deleted_at` IS NOT NULL AND OLD.`deleted_at` IS NULL BEGIN
  DELETE FROM `posts_fts` WHERE `rowid` IN (SELECT `posts`.`seq` FROM `posts` JOIN `threads` ON `threads`.`id` = `posts`.`thread_id` WHERE `threads`.`board_slug` = NEW.`slug`);
END;
