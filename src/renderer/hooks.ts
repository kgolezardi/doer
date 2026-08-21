import { useEffect, useState, useSyncExternalStore } from 'react';
import { doerRepository } from '../data/repository';
import type { TimerSnapshot } from '../shared/types';

const emptyTimer: TimerSnapshot = {
  active: null,
  accumulatedMsByBlock: {},
  displayMode: 'remaining',
  revision: 0,
};

export function useDoerSnapshot() {
  return useSyncExternalStore(doerRepository.subscribe, doerRepository.getSnapshot, doerRepository.getSnapshot);
}

export function useTimerSnapshot(): TimerSnapshot {
  const [snapshot, setSnapshot] = useState<TimerSnapshot>(emptyTimer);
  useEffect(() => {
    let alive = true;
    void window.doer.timer.getSnapshot().then((next) => { if (alive) setSnapshot(next); });
    const unsubscribe = window.doer.timer.subscribe(setSnapshot);
    return () => { alive = false; unsubscribe(); };
  }, []);
  return snapshot;
}

export function elapsedFor(snapshot: TimerSnapshot, blockId: string, now = Date.now()): number {
  const accumulated = snapshot.accumulatedMsByBlock[blockId] ?? 0;
  if (snapshot.active?.id === blockId && snapshot.active.phase === 'running' && snapshot.active.startedAtMs !== null) {
    return accumulated + Math.max(0, now - snapshot.active.startedAtMs);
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
