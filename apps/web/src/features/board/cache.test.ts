import { describe, expect, it } from 'vitest';
import { SLUG } from '../../server/domain.fixture';
import { threadListKey } from './cache';

describe('threadListKey', () => {
  it('is per board and sort', () => {
    expect(threadListKey(SLUG, 'bump')).toEqual(['board', SLUG, 'threads', 'bump']);
    expect(threadListKey(SLUG, 'new')).toEqual(['board', SLUG, 'threads', 'new']);
  });
});
