import { useEffect, useState, useSyncExternalStore } from 'react';
import { appStore } from './app-store';
import type { AppPreferences, TimerState } from '../shared/types';

export async function initializeRendererState(): Promise<void> {
  await appStore.initialize();
}

export function usePreferences(): [AppPreferences, (next: AppPreferences) => void] {
  const value = useSyncExternalStore(
    appStore.subscribe,
    appStore.getPreferences,
    appStore.getPreferences,
  );
  return [value, (next) => appStore.setPreferences(next)];
}

export function useDomainState() {
  return useSyncExternalStore(appStore.subscribe, appStore.getDomain, appStore.getDomain);
}

export function useTimerState(): TimerState {
  return useSyncExternalStore(appStore.subscribe, appStore.getTimer, appStore.getTimer);
}

export function elapsedFor(state: TimerState, blockId: string, now = Date.now()): number {
  const accumulated = state.accumulatedMsByBlock[blockId] ?? 0;
  if (state.active?.id === blockId && state.active.phase === 'running' && state.active.startedAtMs !== null) {
    return accumulated + Math.max(0, now - state.active.startedAtMs);
  }
  return accumulated;
}

export function useNow(active: boolean): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [active]);
  return now;
}
