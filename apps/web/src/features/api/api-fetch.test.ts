import { describe, expect, it, vi } from 'vitest';
import type { ApiFetch } from './client';

const apiFetch: ApiFetch = async () => new Response(null);

vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start')>()),
  getGlobalStartContext: () => ({ apiFetch }),
}));

describe('getApiFetch', () => {
  // Without the Start compiler createIsomorphicFn runs its .server() branch, the SSR one.
  it('takes the in-process fetch from the Start request context during SSR', async () => {
    const { getApiFetch } = await import('./api-fetch');
    expect(getApiFetch()).toBe(apiFetch);
  });
});
