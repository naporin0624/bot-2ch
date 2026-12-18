import { ForbiddenError, PrincipalBannedError, RateLimitedError, StorageUnavailableError } from '@bot-2ch/domain/errors';
import type { Principal } from '@bot-2ch/domain/model';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { createAdminGuard, createWriteGuard, parseAdminPrincipals, RATE_LIMIT_RETRY_AFTER_MS, type WriteGuardDeps } from './write-guard';

const p = (value: string) => value as Principal;
const outage = new StorageUnavailableError();

describe('createWriteGuard', () => {
  it('lets a principal that is neither banned nor over the limit write, keyed by the principal', async () => {
    const limit = vi.fn<WriteGuardDeps['limit']>(() => okAsync(true));
    const guard = createWriteGuard({ environment: 'production', isBanned: () => okAsync(false), limit });

    expect(await guard(p('alice'))).toEqual(ok(undefined));
    expect(limit).toHaveBeenCalledExactlyOnceWith('write:alice');
  });

  it('spends the one shared development bucket in development', async () => {
    const limit = vi.fn<WriteGuardDeps['limit']>(() => okAsync(true));
    const guard = createWriteGuard({ environment: 'development', isBanned: () => okAsync(false), limit });

    expect(await guard(p('dev@localhost'))).toEqual(ok(undefined));
    expect(limit).toHaveBeenCalledExactlyOnceWith('write:dev');
  });

  it('refuses a banned principal before spending its rate limit', async () => {
    const limit = vi.fn<WriteGuardDeps['limit']>(() => okAsync(true));
    const guard = createWriteGuard({ environment: 'production', isBanned: () => okAsync(true), limit });

    expect(await guard(p('mallory'))).toEqual(err(new PrincipalBannedError(p('mallory'))));
    expect(limit).not.toHaveBeenCalled();
  });

  it('answers RATE_LIMITED with a retry delay when over the limit', async () => {
    const guard = createWriteGuard({ environment: 'production', isBanned: () => okAsync(false), limit: () => okAsync(false) });

    expect(await guard(p('alice'))).toEqual(err(new RateLimitedError(RATE_LIMIT_RETRY_AFTER_MS)));
    expect(RATE_LIMIT_RETRY_AFTER_MS).toBe(60_000);
  });

  it('passes storage failures through', async () => {
    expect(await createWriteGuard({ environment: 'production', isBanned: () => errAsync(outage), limit: () => okAsync(true) })(p('a'))).toEqual(err(outage));
    expect(await createWriteGuard({ environment: 'production', isBanned: () => okAsync(false), limit: () => errAsync(outage) })(p('a'))).toEqual(err(outage));
  });
});

describe('parseAdminPrincipals', () => {
  it.each([
    ['', []],
    ['  ', []],
    ['a@example.com', ['a@example.com']],
    [' a@example.com , b ,, ', ['a@example.com', 'b']],
  ])('%j → %j', (raw, expected) => {
    expect([...parseAdminPrincipals(raw)]).toEqual(expected);
  });

  it('treats an unset var as no admins', () => {
    expect(parseAdminPrincipals(undefined).size).toBe(0);
  });
});

describe('createAdminGuard', () => {
  const guard = createAdminGuard(parseAdminPrincipals('root'));

  it('admits a listed principal', () => {
    expect(guard(p('root'), 'delete_post')).toEqual(ok(undefined));
  });

  it('forbids anyone else, naming the action', () => {
    expect(guard(p('rooter'), 'delete_post')).toEqual(err(new ForbiddenError('delete_post')));
  });
});
