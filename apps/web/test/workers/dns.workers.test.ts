import { describe, expect, it } from 'vitest';
import { resolveAddresses } from '../../src/server/repositories/dns';

// node:dns under nodejs_compat in workerd. Resolving a reserved .invalid name fails without depending on any
// particular public answer, which keeps the test independent of the network's DNS data.
describe('resolveAddresses', () => {
  it('rejects a name that has no address', async () => {
    await expect(resolveAddresses('nothing.invalid')).rejects.toThrow('nothing.invalid did not resolve');
  });
});
