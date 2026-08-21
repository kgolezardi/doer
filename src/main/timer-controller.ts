import type { TimerBlockMeta, TimerDisplayMode, TimerSnapshot } from '../shared/types';

export class TimerController {
  private state: TimerSnapshot = {
    active: null,
    accumulatedMsByBlock: {},
    displayMode: 'remaining',
    revision: 0,
  };

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly onChange: (snapshot: TimerSnapshot) => void = () => undefined,
  ) {}

  getSnapshot(): TimerSnapshot {
    return structuredClone(this.state);
  }

  getElapsedMs(blockId: string, at = this.clock()): number {
    const accumulated = this.state.accumulatedMsByBlock[blockId] ?? 0;
    if (this.state.active?.id === blockId && this.state.active.phase === 'running' && this.state.active.startedAtMs !== null) {
      return accumulated + Math.max(0, at - this.state.active.startedAtMs);
    }
    return accumulated;
  }

  start(block: TimerBlockMeta): TimerSnapshot {
    if (this.state.active?.id === block.id) {
      if (this.state.active.phase === 'paused') return this.resume();
      return this.getSnapshot();
    }
    this.commitActiveElapsed();
    this.state.active = { ...block, phase: 'running', startedAtMs: this.clock() };
    return this.publish();
  }

  pause(): TimerSnapshot {
    if (this.state.active?.phase !== 'running') return this.getSnapshot();
    this.commitActiveElapsed();
    if (this.state.active) {
      this.state.active = { ...this.state.active, phase: 'paused', startedAtMs: null };
    }
    return this.publish();
  }

  resume(): TimerSnapshot {
    if (this.state.active?.phase !== 'paused') return this.getSnapshot();
    this.state.active = { ...this.state.active, phase: 'running', startedAtMs: this.clock() };
    return this.publish();
  }

  stop(): TimerSnapshot {
    if (!this.state.active) return this.getSnapshot();
    this.commitActiveElapsed();
    this.state.active = null;
    return this.publish();
  }

  setDisplayMode(mode: TimerDisplayMode): TimerSnapshot {
    if (this.state.displayMode === mode) return this.getSnapshot();
    this.state.displayMode = mode;
    return this.publish();
  }

  syncActiveBlock(block: TimerBlockMeta): TimerSnapshot {
    if (this.state.active?.id !== block.id) return this.getSnapshot();
    this.state.active = { ...this.state.active, ...block };
    return this.publish();
  }

  private commitActiveElapsed(): void {
    const active = this.state.active;
    if (!active || active.phase !== 'running' || active.startedAtMs === null) return;
    const elapsed = Math.max(0, this.clock() - active.startedAtMs);
    this.state.accumulatedMsByBlock[active.id] = (this.state.accumulatedMsByBlock[active.id] ?? 0) + elapsed;
  }

  private publish(): TimerSnapshot {
    this.state.revision += 1;
    const snapshot = this.getSnapshot();
    this.onChange(snapshot);
    return snapshot;
  }
}
