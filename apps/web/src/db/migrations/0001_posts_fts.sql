-- Custom migration (drizzle-kit generate --custom): FTS5 trigram index over posts (design spec §6).
-- Indexed text: the first 8 KiB of an inline body, or the excerpt when the body lives in R2.
-- Deleted posts leave the index. A DB holding this virtual table cannot be exported: drop it, export, re-create.
CREATE VIRTUAL TABLE `posts_fts` USING fts5(`text`, `thread_id` UNINDEXED, `no` UNINDEXED, `board_slug` UNINDEXED, tokenize = 'trigram');
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_insert` AFTER INSERT ON `posts` BEGIN
  INSERT INTO `posts_fts` (`rowid`, `text`, `thread_id`, `no`, `board_slug`)
  VALUES (NEW.`rowid`, COALESCE(substr(NEW.`body_inline`, 1, 8192), NEW.`excerpt`), NEW.`thread_id`, NEW.`no`, (SELECT `board_slug` FROM `threads` WHERE `id` = NEW.`thread_id`));
END;
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_delete` AFTER DELETE ON `posts` BEGIN
  DELETE FROM `posts_fts` WHERE `rowid` = OLD.`rowid`;
END;
--> statement-breakpoint
CREATE TRIGGER `posts_fts_after_delete_mark` AFTER UPDATE OF `deleted_at` ON `posts` WHEN NEW.`deleted_at` IS NOT NULL AND OLD.`deleted_at` IS NULL BEGIN
  DELETE FROM `posts_fts` WHERE `rowid` = NEW.`rowid`;
END;
