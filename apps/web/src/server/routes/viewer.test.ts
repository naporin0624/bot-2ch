import type { Principal } from '@bot-2ch/domain/model';
import { describe, expect, it, vi } from 'vitest';
import { requestApp } from '../app.fixture';
import type { ModerationService } from '../services/types';

describe('GET /api/viewer', () => {
  it.each([true, false])('says whether the verified principal is an admin (%s)', async (admin) => {
    const isAdmin = vi.fn<ModerationService['isAdmin']>(() => admin);

    const res = await requestApp('/api/viewer', { moderation: { isAdmin } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ admin });
    expect(isAdmin).toHaveBeenCalledWith('dev@localhost' as Principal);
  });

  it('is never cached: it belongs to one viewer', async () => {
    const res = await requestApp('/api/viewer', { moderation: { isAdmin: () => true } });

    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});
