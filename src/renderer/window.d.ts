import type { DoerBridge } from '../shared/types';

declare global {
  interface Window {
    doer: DoerBridge;
  }
}

export {};
