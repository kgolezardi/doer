import type { TimerBlockMeta, TimerDisplayMode, TimerState } from '../shared/types';
import { toLocalDate } from '../shared/date';

export class TimerController {
  private state: TimerState;

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly onChange: (state: TimerState) => void = () => undefined,
    initialState?: TimerState,
  ) {
    const day = this.currentDay();
    this.state = structuredClone(initialState ?? {
      day, active: null, accumulatedMsByBlock: {}, displayMode: 'remaining', revision: 0,
    });
    this.normalizeDay(false);
  }

  getState(): TimerState {
    this.normalizeDay(true);
    return this.clone();
  }

  getElapsedMs(blockId: string, at = this.clock()): number {
    this.normalizeDay(true);
    const accumulated = this.state.accumulatedMsByBlock[blockId] ?? 0;
    if (this.state.active?.id === blockId && this.state.active.phase === 'running' && this.state.active.startedAtMs !== null) {
      return accumulated + Math.max(0, at - this.state.active.startedAtMs);
    }
    return accumulated;
  }

  start(block: TimerBlockMeta): TimerState {
    this.normalizeDay(true);
    if (this.state.active?.id === block.id) {
      if (this.state.active.phase === 'paused') return this.resume();
      return this.getState();
    }
    this.commitActiveElapsed();
    this.state.active = { ...block, phase: 'running', startedAtMs: this.clock() };
    return this.publish();
  }

  pause(): TimerState {
    this.normalizeDay(true);
    if (this.state.active?.phase !== 'running') return this.getState();
    this.commitActiveElapsed();
    if (this.state.active) {
      this.state.active = { ...this.state.active, phase: 'paused', startedAtMs: null };
    }
    return this.publish();
  }

  resume(): TimerState {
    this.normalizeDay(true);
    if (this.state.active?.phase !== 'paused') return this.getState();
    this.state.active = { ...this.state.active, phase: 'running', startedAtMs: this.clock() };
    return this.publish();
  }

  stop(): TimerState {
    this.normalizeDay(true);
    if (!this.state.active) return this.getState();
    this.commitActiveElapsed();
    this.state.active = null;
    return this.publish();
  }

  setDisplayMode(mode: TimerDisplayMode): TimerState {
    this.normalizeDay(true);
    if (this.state.displayMode === mode) return this.getState();
    this.state.displayMode = mode;
    return this.publish();
  }

  syncActiveBlock(block: TimerBlockMeta): TimerState {
    this.normalizeDay(true);
    if (this.state.active?.id !== block.id) return this.getState();
    this.state.active = { ...this.state.active, ...block };
    return this.publish();
  }

  setElapsedMs(blockId: string, elapsedMs: number): TimerState {
    this.normalizeDay(true);
    this.state.accumulatedMsByBlock[blockId] = Math.max(0, Math.round(elapsedMs));
    if (this.state.active?.id === blockId && this.state.active.phase === 'running') {
      this.state.active = { ...this.state.active, startedAtMs: this.clock() };
    }
    return this.publish();
  }

  removeBlock(blockId: string): TimerState {
    this.normalizeDay(true);
    const isActive = this.state.active?.id === blockId;
    if (!isActive && !(blockId in this.state.accumulatedMsByBlock)) return this.clone();
    const accumulatedMsByBlock = { ...this.state.accumulatedMsByBlock };
    delete accumulatedMsByBlock[blockId];
    this.state = {
      ...this.state,
      active: isActive ? null : this.state.active,
      accumulatedMsByBlock,
    };
    return this.publish();
  }

  replaceState(state: TimerState): TimerState {
    this.state = structuredClone(state);
    this.normalizeDay(false);
    return this.publish();
  }

  rollover(): TimerState {
    if (!this.normalizeDay(false)) return this.clone();
    return this.publish();
  }

  private commitActiveElapsed(): void {
    const active = this.state.active;
    if (!active || active.phase !== 'running' || active.startedAtMs === null) return;
    const elapsed = Math.max(0, this.clock() - active.startedAtMs);
    this.state.accumulatedMsByBlock[active.id] = (this.state.accumulatedMsByBlock[active.id] ?? 0) + elapsed;
  }

  private publish(): TimerState {
    this.state.revision += 1;
    const state = this.clone();
    this.onChange(state);
    return state;
  }

  private clone(): TimerState {
    return structuredClone(this.state);
  }

  private currentDay(): string {
    return toLocalDate(new Date(this.clock()));
  }

  private normalizeDay(notify: boolean): boolean {
    const day = this.currentDay();
    if (this.state.day === day) return false;
    const now = new Date(this.clock());
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    this.state = {
      ...this.state,
      day,
      accumulatedMsByBlock: {},
      active: this.state.active ? {
        ...this.state.active,
        startedAtMs: this.state.active.phase === 'running' ? midnight : null,
      } : null,
    };
    if (notify) this.publish();
    return true;
  }
}
