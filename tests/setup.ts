import { localAccount, localSync } from '../src/shared/sync';
import '@testing-library/jest-dom/vitest';
import { createEmptyData } from './fixtures/empty-data';

if (!globalThis.crypto.randomUUID) {
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: () => '10000000-0000-4000-8000-000000000001' });
}

if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'doer', {
    configurable: true,
    value: {
      bootstrap: async () => ({
        account: localAccount(), sync: localSync(), workspace: { id: 'local', epoch: 1 },
        domain: createEmptyData('2026-08-21'),
        preferences: { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: true },
        timer: {
          day: '2026-08-21', active: null, accumulatedMsByBlock: {}, displayMode: 'remaining', revision: 0,
        },
      }),
      dispatch: async () => undefined,
      subscribe: () => () => undefined,
      importBackup: async () => ({ status: 'cancelled' }),
      exportBackup: async () => ({ status: 'cancelled' }),
    },
  });
}
