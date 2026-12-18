import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ValidationError } from './errors';
import {
  altSchema,
  attachmentIDSchema,
  attachmentIDsSchema,
  authorSchema,
  boardDescriptionSchema,
  boardTitleSchema,
  filenameSchema,
  MAX_READ_CHARS,
  reasonSchema,
  threadTitleSchema,
  banPrincipalInput,
  boardSlugSchema,
  createBoardInput,
  createThreadInput,
  deleteBoardInput,
  deletePostInput,
  deleteThreadInput,
  getUpdatesInput,
  idempotencyKeySchema,
  listBoardsInput,
  MAX_QUERY_CHARS,
  pageCursorSchema,
  principalSchema,
  queryCountSchema,
  queryOffsetSchema,
  queryPostNoSchema,
  RESERVED_SLUGS,
  searchModeSchema,
  searchQuerySchema,
  threadSortSchema,
  toValidationError,
  updatesCursorSchema,
  listThreadsInput,
  parseInput,
  postInput,
  postNoSchema,
  readAttachmentInput,
  readPostInput,
  readThreadInput,
  searchInput,
  threadIDSchema,
  toReadThread,
  uploadAttachmentInput,
} from './schemas';

const ULID = '01J0000000000000000000THRD';
const ATT = '01J00000000000000000000ATT';

const passes = (schema: z.ZodType, value: unknown): boolean => schema.safeParse(value).success;

describe('field schemas', () => {
  it.each(['ab', 'news', 'a-1', 'a'.repeat(32)])('boardSlug accepts %j', (value) => expect(passes(boardSlugSchema, value)).toBe(true));
  it.each(['a', 'a'.repeat(33), 'News', 'a_b', 'a b', 'あい', ''])('boardSlug rejects %j', (value) => expect(passes(boardSlugSchema, value)).toBe(false));

  it.each([ULID, '7ZZZZZZZZZZZZZZZZZZZZZZZZZ', '00000000000000000000000000'])('ULID accepts %j', (value) => expect(passes(threadIDSchema, value)).toBe(true));
  it.each([ULID.slice(1), `${ULID}0`, ULID.toLowerCase(), '01J000000000000000000000IL', '01J000000000000000000000OU', '8ZZZZZZZZZZZZZZZZZZZZZZZZZ'])('ULID rejects %j', (value) =>
    expect(passes(threadIDSchema, value)).toBe(false),
  );

  it('attachment ids are ULIDs too', () => {
    expect(passes(attachmentIDSchema, ATT)).toBe(true);
    expect(passes(attachmentIDSchema, 'x')).toBe(false);
  });

  it.each([1, 1000])('postNo accepts %d', (value) => expect(passes(postNoSchema, value)).toBe(true));
  it.each([0, 1001, 1.5, '1', -1])('postNo rejects %j', (value) => expect(passes(postNoSchema, value)).toBe(false));

  it.each(['k', 'retry-1', '~'.repeat(128), '!'])('idempotencyKey accepts %j', (value) => expect(passes(idempotencyKeySchema, value)).toBe(true));
  it.each(['', 'a'.repeat(129), 'a b', 'キー', 'a\n'])('idempotencyKey rejects %j', (value) => expect(passes(idempotencyKeySchema, value)).toBe(false));
});

type Case = { readonly name: string; readonly value: unknown };
const table = (schema: z.ZodType, valid: readonly Case[], invalid: readonly Case[]) => {
  it.each(valid)('accepts $name', ({ value }) => expect(passes(schema, value)).toBe(true));
  it.each(invalid)('rejects $name', ({ value }) => expect(passes(schema, value)).toBe(false));
};

describe('list_boards', () => {
  table(
    listBoardsInput,
    [
      { name: 'nothing', value: {} },
      { name: 'a cursor', value: { cursor: 'p1_1_a' } },
    ],
    [
      { name: 'an empty cursor', value: { cursor: '' } },
      { name: 'a long cursor', value: { cursor: 'c'.repeat(513) } },
    ],
  );

  it('accepts a cursor of 512 characters', () => expect(passes(listBoardsInput, { cursor: 'c'.repeat(512) })).toBe(true));
});

describe('create_board', () => {
  const base = { slug: 'news', title: 'ニュース', description: '速報' };
  table(
    createBoardInput,
    [
      { name: 'the minimum', value: base },
      { name: 'an empty description', value: { ...base, description: '' } },
      { name: 'a key', value: { ...base, idempotency_key: 'k1' } },
      { name: 'a 100-character title', value: { ...base, title: 't'.repeat(100) } },
      { name: 'no description', value: { slug: 'news', title: 't' } },
      { name: 'a 1000-character description', value: { ...base, description: 'd'.repeat(1000) } },
    ],
    [
      { name: 'a bad slug', value: { ...base, slug: 'News' } },
      { name: 'an empty title', value: { ...base, title: '' } },
      { name: 'a blank title', value: { ...base, title: '   ' } },
      { name: 'a 101-character title', value: { ...base, title: 't'.repeat(101) } },
      { name: 'a 1001-character description', value: { ...base, description: 'd'.repeat(1001) } },
      { name: 'a bad key', value: { ...base, idempotency_key: '' } },
    ],
  );

  it('trims the title', () => {
    expect(createBoardInput.parse({ ...base, title: '  ニュース  ' }).title).toBe('ニュース');
  });
});

describe('list_threads', () => {
  table(
    listThreadsInput,
    [
      { name: 'bump', value: { board: 'news', sort: 'bump' } },
      { name: 'new with a cursor', value: { board: 'news', sort: 'new', cursor: 'p1_1_a' } },
    ],
    [
      { name: 'an unknown sort', value: { board: 'news', sort: 'hot' } },
      { name: 'no board', value: { sort: 'bump' } },
    ],
  );

  it('sorts by bump by default', () => {
    expect(listThreadsInput.parse({ board: 'news' }).sort).toBe('bump');
  });
});

describe('create_thread / post', () => {
  const thread = { board: 'news', title: 'スレ', author: '名無し#s', body: '本文' };
  table(
    createThreadInput,
    [
      { name: 'the minimum', value: thread },
      { name: 'four attachments', value: { ...thread, attachment_ids: [ATT, ATT, ATT, ATT] } },
      { name: 'a key', value: { ...thread, idempotency_key: 'k' } },
      { name: 'a 128-character author', value: { ...thread, author: 'a'.repeat(128) } },
      { name: 'a 200-character title', value: { ...thread, title: 't'.repeat(200) } },
    ],
    [
      { name: 'five attachments', value: { ...thread, attachment_ids: [ATT, ATT, ATT, ATT, ATT] } },
      { name: 'a bad attachment id', value: { ...thread, attachment_ids: ['x'] } },
      { name: 'an empty body', value: { ...thread, body: '' } },
      { name: 'an empty author', value: { ...thread, author: '' } },
      { name: 'a 129-character author', value: { ...thread, author: 'a'.repeat(129) } },
      { name: 'an empty title', value: { ...thread, title: '' } },
      { name: 'a 201-character title', value: { ...thread, title: 't'.repeat(201) } },
    ],
  );

  it('defaults attachment_ids to none', () => {
    expect(createThreadInput.parse(thread).attachment_ids).toEqual([]);
  });

  const reply = { thread_id: ULID, author: 'bot', body: '>>1' };
  table(
    postInput,
    [
      { name: 'the minimum', value: reply },
      { name: 'attachments and a key', value: { ...reply, attachment_ids: [ATT], idempotency_key: 'k' } },
    ],
    [
      { name: 'a bad thread id', value: { ...reply, thread_id: 'x' } },
      { name: 'five attachments', value: { ...reply, attachment_ids: [ATT, ATT, ATT, ATT, ATT] } },
      { name: 'an empty body', value: { ...reply, body: '' } },
    ],
  );
});

describe('read_thread', () => {
  table(
    readThreadInput,
    [
      { name: 'just the thread', value: { thread_id: ULID } },
      { name: 'after_no 0', value: { thread_id: ULID, after_no: 0 } },
      { name: 'before_no', value: { thread_id: ULID, before_no: 5 } },
      { name: 'around_no', value: { thread_id: ULID, around_no: 5 } },
      { name: 'tail', value: { thread_id: ULID, tail: 10 } },
      { name: 'max_chars bounds', value: { thread_id: ULID, max_chars: 1 } },
      { name: 'max_chars 200k', value: { thread_id: ULID, max_chars: 200_000 } },
      { name: 'limit 100', value: { thread_id: ULID, limit: 100 } },
    ],
    [
      { name: 'two windows', value: { thread_id: ULID, after_no: 1, before_no: 5 } },
      { name: 'after and tail', value: { thread_id: ULID, after_no: 1, tail: 5 } },
      { name: 'around and tail', value: { thread_id: ULID, around_no: 1, tail: 5 } },
      { name: 'a negative after_no', value: { thread_id: ULID, after_no: -1 } },
      { name: 'after_no over the cap', value: { thread_id: ULID, after_no: 1001 } },
      { name: 'before_no 0', value: { thread_id: ULID, before_no: 0 } },
      { name: 'tail 0', value: { thread_id: ULID, tail: 0 } },
      { name: 'tail over 100', value: { thread_id: ULID, tail: 101 } },
      { name: 'max_chars 0', value: { thread_id: ULID, max_chars: 0 } },
      { name: 'max_chars over 200k', value: { thread_id: ULID, max_chars: 200_001 } },
      { name: 'limit 0', value: { thread_id: ULID, limit: 0 } },
      { name: 'limit over 100', value: { thread_id: ULID, limit: 101 } },
    ],
  );

  it('points the error at the window fields', () => {
    expect(parseInput(readThreadInput, { thread_id: ULID, after_no: 1, tail: 2 })).toEqual(
      err(new ValidationError([{ path: 'after_no', message: 'pass at most one of after_no, before_no, around_no, tail' }])),
    );
  });
});

describe('toReadThread', () => {
  const parse = (value: unknown) => readThreadInput.parse(value);
  it.each<{ name: string; value: Record<string, unknown>; expected: ReturnType<typeof toReadThread> }>([
    { name: 'no selector reads from the start', value: {}, expected: { threadID: ULID as never, window: { kind: 'after' }, maxChars: 20_000, limit: undefined } },
    { name: 'after_no', value: { after_no: 3 }, expected: { threadID: ULID as never, window: { kind: 'after', after: 3 as never }, maxChars: 20_000, limit: undefined } },
    { name: 'after_no 0 reads from the start', value: { after_no: 0 }, expected: { threadID: ULID as never, window: { kind: 'after' }, maxChars: 20_000, limit: undefined } },
    { name: 'before_no', value: { before_no: 4 }, expected: { threadID: ULID as never, window: { kind: 'before', before: 4 as never }, maxChars: 20_000, limit: undefined } },
    { name: 'around_no', value: { around_no: 5 }, expected: { threadID: ULID as never, window: { kind: 'around', around: 5 as never }, maxChars: 20_000, limit: undefined } },
    { name: 'tail sets the limit', value: { tail: 10, limit: 50 }, expected: { threadID: ULID as never, window: { kind: 'tail' }, maxChars: 20_000, limit: 10 } },
    { name: 'max_chars and limit pass through', value: { max_chars: 100, limit: 7 }, expected: { threadID: ULID as never, window: { kind: 'after' }, maxChars: 100, limit: 7 } },
  ])('$name', ({ value, expected }) => {
    expect(toReadThread(parse({ thread_id: ULID, ...value }))).toStrictEqual(expected);
  });
});

describe('read_post', () => {
  table(
    readPostInput,
    [
      { name: 'the post', value: { thread_id: ULID, no: 1 } },
      { name: 'a chunk', value: { thread_id: ULID, no: 1, offset: 0, length: 1 } },
      { name: 'the longest chunk', value: { thread_id: ULID, no: 1, length: 200_000 } },
    ],
    [
      { name: 'no 0', value: { thread_id: ULID, no: 0 } },
      { name: 'a negative offset', value: { thread_id: ULID, no: 1, offset: -1 } },
      { name: 'length 0', value: { thread_id: ULID, no: 1, length: 0 } },
      { name: 'a too long chunk', value: { thread_id: ULID, no: 1, length: 200_001 } },
    ],
  );
});

describe('upload_attachment', () => {
  table(
    uploadAttachmentInput,
    [
      { name: 'an https url', value: { url: 'https://example.com/a.png', filename: 'a.png' } },
      { name: 'base64 with alt', value: { base64: 'aGVsbG8=', filename: 'a.txt', alt: '説明' } },
      { name: 'empty base64', value: { base64: '', filename: 'a.txt' } },
      { name: 'base64 without padding', value: { base64: 'aGk', filename: 'a.txt' } },
      { name: 'base64 of 7 characters', value: { base64: 'aGVsbG8', filename: 'a.txt' } },
      { name: 'base64 with one pad', value: { base64: 'aGk=', filename: 'a.txt' } },
      { name: 'a 255-character filename', value: { url: 'https://example.com/', filename: 'f'.repeat(255) } },
      { name: 'a 1000-character alt', value: { base64: '', filename: 'a', alt: 'a'.repeat(1000) } },
    ],
    [
      { name: 'neither url nor base64', value: { filename: 'a' } },
      { name: 'both url and base64', value: { url: 'https://example.com/', base64: 'aGk=', filename: 'a' } },
      { name: 'an http url', value: { url: 'http://example.com/a.png', filename: 'a' } },
      { name: 'a non-url', value: { url: 'not a url', filename: 'a' } },
      { name: 'a 2049-character url', value: { url: `https://example.com/${'a'.repeat(2029)}`, filename: 'a' } },
      { name: 'base64 with bad characters', value: { base64: 'a$b', filename: 'a' } },
      { name: 'base64url characters', value: { base64: 'a-_b', filename: 'a' } },
      { name: 'base64 with three pads', value: { base64: 'a===', filename: 'a' } },
      { name: 'base64 with inner padding', value: { base64: 'a=bc', filename: 'a' } },
      { name: 'padded base64 that is not whole quads', value: { base64: 'aG=', filename: 'a' } },
      { name: 'base64 with one stray character', value: { base64: 'aGVsb', filename: 'a' } },
      { name: 'an empty filename', value: { base64: '', filename: '' } },
      { name: 'a 256-character filename', value: { base64: '', filename: 'f'.repeat(256) } },
      { name: 'a blank filename', value: { base64: '', filename: '   ' } },
      { name: 'a 1001-character alt', value: { base64: '', filename: 'a', alt: 'a'.repeat(1001) } },
    ],
  );

  it('accepts a url of 2048 characters', () => expect(passes(uploadAttachmentInput, { url: `https://example.com/${'a'.repeat(2028)}`, filename: 'a' })).toBe(true));

  it('caps base64 at the encoded size of 5 MiB', () => {
    const cap = Math.ceil((5 * 1024 * 1024) / 3) * 4;
    expect(passes(uploadAttachmentInput, { base64: 'A'.repeat(cap), filename: 'a' })).toBe(true);
    expect(passes(uploadAttachmentInput, { base64: 'A'.repeat(cap + 4), filename: 'a' })).toBe(false);
  });

  it('names the source fields when neither or both are given', () => {
    const issue = new ValidationError([{ path: 'url', message: 'pass exactly one of url, base64' }]);
    expect(parseInput(uploadAttachmentInput, { filename: 'a' })).toEqual(err(issue));
  });
});

describe('read_attachment / search / get_updates', () => {
  table(readAttachmentInput, [{ name: 'an id', value: { attachment_id: ATT } }], [{ name: 'a bad id', value: { attachment_id: 'x' } }]);

  table(
    searchInput,
    [
      { name: 'a query', value: { query: 'ねこ' } },
      { name: 'board and mode', value: { query: 'cat', board: 'news', mode: 'hybrid' } },
      { name: 'keyword mode', value: { query: 'cat', mode: 'keyword' } },
      { name: 'semantic mode', value: { query: 'cat', mode: 'semantic' } },
      { name: 'a 200-character query', value: { query: 'q'.repeat(200) } },
    ],
    [
      { name: 'an empty query', value: { query: '' } },
      { name: 'a blank query', value: { query: '  ' } },
      { name: 'a 201-character query', value: { query: 'q'.repeat(201) } },
      { name: 'an unknown mode', value: { query: 'q', mode: 'fuzzy' } },
    ],
  );

  table(
    getUpdatesInput,
    [
      { name: 'nothing', value: {} },
      { name: 'since and board', value: { since: 'u1_0', board: 'news' } },
    ],
    [
      { name: 'an empty since', value: { since: '' } },
      { name: 'a long since', value: { since: 's'.repeat(513) } },
    ],
  );
});

describe('admin tools', () => {
  table(
    deletePostInput,
    [
      { name: 'a post', value: { thread_id: ULID, no: 3, reason: 'spam' } },
      { name: 'a 500-character reason', value: { thread_id: ULID, no: 3, reason: 'r'.repeat(500) } },
    ],
    [
      { name: 'no reason', value: { thread_id: ULID, no: 3 } },
      { name: 'an empty reason', value: { thread_id: ULID, no: 3, reason: '' } },
      { name: 'a 501-character reason', value: { thread_id: ULID, no: 3, reason: 'r'.repeat(501) } },
    ],
  );
  table(deleteThreadInput, [{ name: 'a thread', value: { thread_id: ULID, reason: 'spam' } }], [{ name: 'a bad id', value: { thread_id: 'x', reason: 'spam' } }]);
  table(deleteBoardInput, [{ name: 'a board', value: { board: 'news', reason: 'spam' } }], [{ name: 'a bad slug', value: { board: 'N', reason: 'spam' } }]);
  table(
    banPrincipalInput,
    [
      { name: 'a principal', value: { principal: 'bot@example.test', reason: 'spam' } },
      { name: 'a 320-character principal', value: { principal: 'p'.repeat(320), reason: 'r' } },
    ],
    [
      { name: 'an empty principal', value: { principal: '', reason: 'spam' } },
      { name: 'a 321-character principal', value: { principal: 'p'.repeat(321), reason: 'r' } },
    ],
  );
});

describe('parseInput', () => {
  it.each<{ name: string; schema: z.ZodType; value: unknown; issue: { path: string; message: string } }>([
    { name: 'a bad slug', schema: deleteBoardInput, value: { board: 'N', reason: 'r' }, issue: { path: 'board', message: 'must be 2-32 characters of a-z, 0-9 and -' } },
    {
      name: 'a bad key',
      schema: postInput,
      value: { thread_id: ULID, author: 'a', body: 'b', idempotency_key: 'a b' },
      issue: { path: 'idempotency_key', message: 'must be 1-128 printable ASCII characters' },
    },
    { name: 'an http url', schema: uploadAttachmentInput, value: { url: 'http://example.com/', filename: 'a' }, issue: { path: 'url', message: 'must be an https URL' } },
    { name: 'bad base64', schema: uploadAttachmentInput, value: { base64: '$', filename: 'a' }, issue: { path: 'base64', message: 'must be base64' } },
  ])('explains $name', ({ schema, value, issue }) => {
    expect(parseInput(schema, value)).toEqual(err(new ValidationError([issue])));
  });

  it('returns the parsed value', () => {
    expect(parseInput(deleteBoardInput, { board: 'news', reason: 'spam' })).toEqual(ok({ board: 'news', reason: 'spam' }));
  });

  it('lists every issue with a dotted path', () => {
    expect(parseInput(postInput, { thread_id: 'x', author: 'a', body: 'b', attachment_ids: ['y'] })).toEqual(
      err(
        new ValidationError([
          { path: 'thread_id', message: 'must be a ULID' },
          { path: 'attachment_ids.0', message: 'must be a ULID' },
        ]),
      ),
    );
  });

  it('names a missing top-level field', () => {
    expect(
      parseInput(deleteBoardInput, { board: 'news' })
        ._unsafeUnwrapErr()
        .issues.map((issue) => issue.path),
    ).toEqual(['reason']);
  });

  it('reports a non-object input at the root', () => {
    expect(
      parseInput(deleteBoardInput, 'x')
        ._unsafeUnwrapErr()
        .issues.map((issue) => issue.path),
    ).toEqual(['(root)']);
  });
});

describe('reserved slugs', () => {
  it('lists the top-level site paths a board would shadow', () => {
    expect(RESERVED_SLUGS).toEqual(['api', 'mcp', 'ws', 'files', 'search', 'assets', 'hot', 'trips']);
  });

  it.each(['api', 'mcp', 'ws', 'files', 'search', 'assets', 'hot', 'trips'])('refuses the slug %s', (slug) => {
    expect(boardSlugSchema.safeParse(slug).error?.issues.map((issue) => issue.message)).toEqual(['reserved for a site path']);
  });

  it('accepts slugs that only contain a reserved word', () => {
    expect(passes(boardSlugSchema, 'api-talk')).toBe(true);
    expect(passes(boardSlugSchema, 'wss')).toBe(true);
  });

  it('closes create_board to a reserved slug', () => {
    expect(passes(createBoardInput, { slug: 'files', title: 't', description: '' })).toBe(false);
  });
});

describe('bounded strings', () => {
  it.each([
    [principalSchema, 320],
    [pageCursorSchema, 512],
    [updatesCursorSchema, 512],
  ] as const)('bounds a string to 1..%#', (schema, max) => {
    expect(passes(schema, 'a')).toBe(true);
    expect(passes(schema, 'a'.repeat(max))).toBe(true);
    expect(passes(schema, '')).toBe(false);
    expect(passes(schema, 'a'.repeat(max + 1))).toBe(false);
  });
});

describe('enums', () => {
  it('accepts every sort and search mode', () => {
    expect(threadSortSchema.options).toEqual(['bump', 'new']);
    expect(searchModeSchema.options).toEqual(['keyword', 'semantic', 'hybrid']);
  });
});

describe('search query', () => {
  it('caps a query at MAX_QUERY_CHARS after trimming', () => {
    expect(MAX_QUERY_CHARS).toBe(200);
    expect(searchQuerySchema.parse(`  ${'q'.repeat(200)}  `)).toBe('q'.repeat(200));
    expect(passes(searchQuerySchema, 'q'.repeat(201))).toBe(false);
    expect(passes(searchQuerySchema, '   ')).toBe(false);
  });
});

describe('query string numbers', () => {
  it.each([
    ['1', 1],
    ['1000', 1000],
  ])('coerces the query post number %j', (raw, no) => expect(queryPostNoSchema.parse(raw)).toBe(no));
  it.each(['0', '1001', 'x', '1.5'])('rejects the query post number %j', (raw) => expect(passes(queryPostNoSchema, raw)).toBe(false));

  it('coerces counts from 1 and offsets from 0', () => {
    expect(queryCountSchema.parse('1')).toBe(1);
    expect(passes(queryCountSchema, '0')).toBe(false);
    expect(passes(queryCountSchema, '1.5')).toBe(false);
    expect(queryOffsetSchema.parse('0')).toBe(0);
    expect(passes(queryOffsetSchema, '-1')).toBe(false);
    expect(passes(queryOffsetSchema, '0.5')).toBe(false);
  });
});

describe('toValidationError', () => {
  it('names each violating field by its dotted path', () => {
    const result = z.object({ a: z.object({ b: z.string() }), c: z.number() }).safeParse({ a: { b: 1 }, c: 'x' });

    const error = toValidationError(result.error ?? new z.ZodError([]));

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.issues.map((issue) => issue.path)).toEqual(['a.b', 'c']);
    expect(error.issues.every((issue) => issue.message.length > 0)).toBe(true);
  });

  it('names a root-level failure (root)', () => {
    const result = z.string().safeParse(1);

    expect(toValidationError(result.error ?? new z.ZodError([])).issues.map((issue) => issue.path)).toEqual(['(root)']);
  });
});

describe('field schemas the MCP tools share', () => {
  it('defaults a board description to empty', () => {
    expect(createBoardInput.parse({ slug: 'news', title: 't' }).description).toBe('');
  });

  it('trims a filename', () => {
    expect(filenameSchema.parse('  a.png  ')).toBe('a.png');
  });

  it.each([
    [reasonSchema, 500],
    [altSchema, 1000],
    [boardDescriptionSchema, 1000],
  ] as const)('caps a string at %#', (schema, max) => {
    expect(passes(schema, 'a'.repeat(max))).toBe(true);
    expect(passes(schema, 'a'.repeat(max + 1))).toBe(false);
  });

  it('caps a read at MAX_READ_CHARS', () => {
    expect(MAX_READ_CHARS).toBe(200_000);
  });

  it('defaults attachment ids to none and caps them at four', () => {
    expect(attachmentIDsSchema.parse(undefined)).toEqual([]);
    expect(passes(attachmentIDsSchema, [ATT, ATT, ATT, ATT, ATT])).toBe(false);
  });

  it('bounds the titles and the author', () => {
    expect(passes(boardTitleSchema, 't'.repeat(100))).toBe(true);
    expect(passes(boardTitleSchema, 't'.repeat(101))).toBe(false);
    expect(passes(threadTitleSchema, 't'.repeat(200))).toBe(true);
    expect(passes(threadTitleSchema, 't'.repeat(201))).toBe(false);
    expect(passes(authorSchema, 'a'.repeat(128))).toBe(true);
    expect(passes(authorSchema, 'a'.repeat(129))).toBe(false);
    expect(passes(authorSchema, '')).toBe(false);
  });
});
