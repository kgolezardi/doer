// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { CloudClient } from '../src/main/cloud-client';

const encryption = { isEncryptionAvailable: () => true, encryptString: (text: string) => Buffer.from(text), decryptString: (data: Buffer) => data.toString() };
describe('authenticated cloud request binding', () => {
  it('does not send queued work using a different account after session refresh', async () => {
    const cloud = new CloudClient({ supabaseUrl: '', publishableKey: '', powerSyncUrl: '' }, '/private/tmp/doer-token-binding-test', encryption);
    Object.defineProperty(cloud, 'client', { value: { auth: {
      getSession: async () => ({ data: { session: { user: { id: 'first-account' }, expires_at: 1 } }, error: null }),
      refreshSession: async () => ({ data: { session: { user: { id: 'second-account' }, access_token: 'another-session' } }, error: null }),
    } } });
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      await expect(cloud.call('mutate', {}, 'first-account')).rejects.toThrow('account changed');
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });
});
