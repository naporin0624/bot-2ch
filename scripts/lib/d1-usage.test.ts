import { describe, expect, it } from 'vitest';
import { databaseUsageOf, fileSizeOf, isUnused, maskValues, sinceOf, statementsOf, usageLines, utcDays } from './d1-usage';

const DATABASE = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const usage = (id: string, rowsRead: number, rowsWritten: number) => ({ database_id: id, database_name: 'made-up', queries: 3, rows_read: rowsRead, rows_written: rowsWritten });
const statement = (query: string, executions: number, rowsRead: number) => ({
  query,
  executions,
  rows_read: rowsRead,
  rows_returned: 1,
  rows_written: 0,
  avg_duration_ms: 1,
  total_duration_ms: 2,
  database_id: DATABASE,
});

describe('utcDays', () => {
  it('ends with the day so far, after whole UTC days, oldest first', () => {
    expect(utcDays(Date.parse('2026-03-01T05:30:00.000Z'), 3)).toEqual([
      { day: '2026-02-27', since: '2026-02-27T00:00:00.000Z', until: '2026-02-28T00:00:00.000Z' },
      { day: '2026-02-28', since: '2026-02-28T00:00:00.000Z', until: '2026-03-01T00:00:00.000Z' },
      { day: '2026-03-01', since: '2026-03-01T00:00:00.000Z', until: '2026-03-01T05:30:00.000Z' },
    ]);
  });
});

describe('databaseUsageOf', () => {
  it.each([
    ['a bare list', [usage(OTHER, 9, 9), usage(DATABASE, 1500, 20)]],
    ['an API envelope', { result: [usage(DATABASE, 1500, 20)] }],
  ])('finds the database in %s', (_name, response) => {
    expect(databaseUsageOf(response, DATABASE, 100)).toEqual({ rowsRead: 1500, rowsWritten: 20 });
  });

  it('is zero for a database the list leaves out: it had no usage', () => {
    expect(databaseUsageOf([usage(OTHER, 9, 9)], DATABASE, 2)).toEqual({ rowsRead: 0, rowsWritten: 0 });
  });

  it('says when a full list leaves the database out: it may come after the last one', () => {
    expect(databaseUsageOf([usage(OTHER, 9, 9)], DATABASE, 1)).toBe('past the list');
  });

  it.each([null, 'text', {}, { result: 'x' }, [{ database_id: DATABASE }], [{ ...usage(DATABASE, 1, 1), rows_written: '1' }], [{ ...usage(DATABASE, 1, 1), rows_read: '1' }]])(
    'is undefined for the unreadable %j',
    (response) => {
      expect(databaseUsageOf(response, DATABASE, 100)).toBeUndefined();
    },
  );
});

describe('isUnused', () => {
  const idle = { rowsRead: 0, rowsWritten: 0 };

  it.each([
    [[idle, idle], true],
    [[idle, { rowsRead: 1, rowsWritten: 0 }], false],
    [[{ rowsRead: 0, rowsWritten: 1 }, idle], false],
  ])('%j: %s', (days, expected) => {
    expect(isUnused(days)).toBe(expected);
  });
});

describe('sinceOf', () => {
  const NOW = Date.parse('2026-03-08T05:30:00.000Z');

  it.each([
    ['2026-03-08T04:30:00Z', '2026-03-08T04:30:00.000Z'],
    ['2026-03-08T13:30:00.5+09:00', '2026-03-08T04:30:00.500Z'],
    ['2026-03-08T04:30:00.25Z', '2026-03-08T04:30:00.250Z'],
    ['2026-03-01T05:35:00Z', '2026-03-01T05:35:00.000Z'],
  ])('reads %s', (text, since) => {
    expect(sinceOf(text, NOW)).toBe(since);
  });

  it.each([
    '',
    '1h',
    '2026-03-08',
    '2026-03-08T04:30:00',
    '2026-03-08 04:30 (Z)',
    '2026-03-08T25:30:00Z',
    '2026-03-08T05:30:00Z',
    '2026-03-01T05:34:59Z',
    '+002026-03-08T04:30:00Z',
    '2026-03-08T04:30:00Z\u0000',
  ])('does not take %j', (text) => {
    expect(sinceOf(text, NOW)).toBeUndefined();
  });
});

describe('fileSizeOf', () => {
  it.each([{ file_size: 2048 }, { result: { file_size: 2048 } }])('reads %j', (response) => {
    expect(fileSizeOf(response)).toBe(2048);
  });

  it.each([null, {}, { file_size: '2048' }])('is undefined for %j', (response) => {
    expect(fileSizeOf(response)).toBeUndefined();
  });
});

describe('statementsOf', () => {
  it('reads the runs and rows of each statement on one line', () => {
    expect(statementsOf([statement('SELECT a,\n   b\tFROM posts ', 4, 1000)], {})).toEqual([{ sql: 'SELECT a, b FROM posts', runs: 4, rowsRead: 1000 }]);
  });

  it.each([
    ["WHERE id = 'abc' AND t = 'it''s'", "WHERE id = '…' AND t = '…'"],
    ["WHERE id = 'cut off in the mid", "WHERE id = '…'"],
    ["LIKE ? ESCAPE '\\' AND x = ?", "LIKE ? ESCAPE '…' AND x = ?"],
    [`WHERE id = "${DATABASE}"`, 'WHERE id = "…"'],
    ['WHERE id = "01JFZ8Y3X5K7M9N0P1Q2R3S4TA"', 'WHERE id = "…"'],
    [`WHERE id = ${DATABASE}`, 'WHERE id = ***'],
    ['WHERE name = "alice" AND x = "a ""b"" c"', 'WHERE name = "…" AND x = "…"'],
    ['WHERE name = "cut off in the mid', 'WHERE name = "…"'],
    [`WHERE a = "it's" AND b = 'say "hi"' AND c = ?`, `WHERE a = "…" AND b = '…' AND c = ?`],
    ['select "id" from "posts" where "no" = ?', 'select "…" from "posts" where "…" = ?'],
    ['FROM someone@example.com', 'FROM ***'],
    ['WHERE name IS DISTINCT FROM "alice"', 'WHERE name IS DISTINCT FROM "…"'],
    ['FROM "posts" JOIN "threads" ON 1', 'FROM "posts" JOIN "threads" ON 1'],
    ['FROM "posts""alice"', 'FROM "…"'],
    ["SELECT 1 -- it's mine\nWHERE name = 'alice'", "SELECT 1 /*…*/ WHERE name = '…'"],
    ["SELECT 1 /* it's\nmine */ WHERE name = 'alice'", "SELECT 1 /*…*/ WHERE name = '…'"],
    ['SELECT 1 /* cut off in the mid', 'SELECT 1 /*…*/'],
    ["WHERE a = '-- /*' AND b = 'alice'", "WHERE a = '…' AND b = '…'"],
    ['FROM acme_backup', 'FROM ***_backup'],
  ])('hides the values written into %s', (query, sql) => {
    expect(statementsOf([statement(query, 1, 1)], { BOT2CH_CF_PROFILE: 'acme' })?.map((row) => row.sql)).toEqual([sql]);
  });

  it('keeps a statement of 200 characters whole', () => {
    const sql = `SELECT ${'x'.repeat(193)}`;

    expect(statementsOf([statement(sql, 1, 1)], {})?.map((row) => row.sql)).toEqual([sql]);
  });

  it('cuts a longer one', () => {
    const [row] = statementsOf([statement(`SELECT ${'x'.repeat(300)}`, 1, 1)], {}) ?? [];

    expect(row?.sql).toBe(`SELECT ${'x'.repeat(193)}…`);
  });

  it.each([
    null,
    {},
    [{ query: 'SELECT 1' }],
    [{ ...statement('SELECT 1', 1, 1), query: 3 }],
    [{ ...statement('SELECT 1', 1, 1), executions: '1' }],
    [{ ...statement('SELECT 1', 1, 1), rows_read: '1' }],
  ])('is undefined for the unreadable %j', (response) => {
    expect(statementsOf(response, {})).toBeUndefined();
  });
});

describe('maskValues', () => {
  it('hides the deployment values, the longest first, each part of a list, and any id or address', () => {
    const env = { BOT2CH_CF_PROFILE: 'acme', BOT2CH_DOMAINS: 'bbs.acme.test, www.acme.test', CLOUDFLARE_ACCOUNT_ID: 'account-1', BOT2CH_EMPTY: '', HOME: 'home' };

    expect(maskValues(`acme at bbs.acme.test and www.acme.test in account-1, home, ${DATABASE}, ${'ab12'.repeat(8)}, someone@example.com`, env)).toBe('*** at *** and *** in ***, home, ***, ***, ***');
  });

  it.each([
    ['a hex run longer than an id', `key ${'ab12'.repeat(9)} end`, 'key *** end'],
    ['a ULID', 'thread 01JFZ8Y3X5K7M9N0P1Q2R3S4TA end', 'thread *** end'],
    ['an address on a subdomain', 'to someone@mail.example.com end', 'to *** end'],
  ])('hides %s', (_name, text, masked) => {
    expect(maskValues(text, {})).toBe(masked);
  });

  it('takes only the variables that start with a deployment prefix and have a value', () => {
    expect(maskValues('blue green', { MY_BOT2CH_COLOR: 'blue', BOT2CH_COLOR: 'green', BOT2CH_UNSET: undefined })).toBe('blue ***');
  });
});

describe('usageLines', () => {
  it('prints the size, a row per day and the statements with their rows per run', () => {
    const lines = usageLines({
      bytes: 12 * 1024 * 1024 + 524_288,
      days: [
        { day: '2026-02-28', rowsRead: 1_500_000, rowsWritten: 42 },
        { day: '2026-03-01', rowsRead: 0, rowsWritten: 0 },
      ],
      statements: [
        { sql: 'SELECT 1', runs: 318, rowsRead: 808_781 },
        { sql: 'SELECT 2', runs: 0, rowsRead: 5 },
      ],
    });

    expect(lines).toEqual([
      'size: 12.5 MiB',
      '',
      'day (UTC)          rows read  rows written',
      '2026-02-28         1,500,000            42',
      '2026-03-01                 0             0  (so far)',
      '',
      'top statements by rows read, last 24 hours (sampled estimates)',
      '     rows read      runs    rows/run  statement',
      '       808,781       318       2,543  SELECT 1',
      '             5         0           -  SELECT 2',
    ]);
  });

  it('says since when the statements are', () => {
    expect(usageLines({ bytes: 0, days: [], statements: [], since: '2026-03-08T04:30:00.000Z' })).toContain('top statements by rows read, since 2026-03-08T04:30:00.000Z (sampled estimates)');
  });
});
