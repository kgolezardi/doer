import type { DoerBridge } from '../shared/api';

declare global {
  interface Window {
    doer: DoerBridge;
  }
}

export {};
