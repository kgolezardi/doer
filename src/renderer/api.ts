import type { DoerBridge } from '../shared/api';

export function requireDoerBridge(): DoerBridge {
  const bridge = typeof window === 'undefined' ? undefined : window.doer;
  if (!bridge) throw new Error('The Doer preload bridge is unavailable. The renderer must run through Electron preload.');

  const requiredMethods = ['bootstrap', 'dispatch', 'subscribe', 'importBackup', 'exportBackup'] as const;
  const missing = requiredMethods.filter((method) => typeof bridge[method] !== 'function');
  if (missing.length > 0) throw new Error(`The Doer preload bridge is incomplete. Missing: ${missing.join(', ')}.`);
  return bridge;
}

export const api = requireDoerBridge();
