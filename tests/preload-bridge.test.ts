import { describe, expect, it } from 'vitest';
import { requireDoerBridge } from '../src/renderer/api';

describe('preload bridge validation', () => {
  it('returns the complete preload bridge', () => {
    expect(requireDoerBridge()).toBe(window.doer);
  });

  it('reports missing bridge methods before renderer code uses them', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'doer');
    Object.defineProperty(window, 'doer', { configurable: true, value: { bootstrap: () => undefined } });
    try {
      expect(() => requireDoerBridge()).toThrow(/dispatch/);
      expect(() => requireDoerBridge()).toThrow(/subscribe/);
      expect(() => requireDoerBridge()).toThrow(/exportBackup/);
    } finally {
      if (descriptor) Object.defineProperty(window, 'doer', descriptor);
    }
  });
});
