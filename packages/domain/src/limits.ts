/** Posts a thread can hold; the 1000th post makes it `full` (dat落ち, design spec Q4). */
export const MAX_POSTS_PER_THREAD = 1000;

/** Attachments one post can carry (design spec R4). */
export const MAX_ATTACHMENTS_PER_POST = 4;

/** An upload that is not attached within this time is swept by the Cron (design spec §5). */
export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
