import { describe, expect, it } from 'vitest';
import { TimerController } from '../src/main/timer-controller';

const focus = { id: 'focus', name: 'Focus', allocationSeconds: 10 };
const reading = { id: 'reading', name: 'Reading', allocationSeconds: 30 };

describe('TimerController', () => {
  it('starts, pauses, resumes, and accumulates sessions with a fake clock', () => {
    let now = 1_000;
    const timer = new TimerController(() => now);
    timer.start(focus);
    now += 4_000;
    timer.pause();
    expect(timer.getElapsedMs('focus')).toBe(4_000);
    now += 9_000;
    timer.resume();
    now += 3_000;
    timer.pause();
    expect(timer.getElapsedMs('focus')).toBe(7_000);
  });

  it('exclusively switches and commits the prior timer', () => {
    let now = 0;
    const timer = new TimerController(() => now);
    timer.start(focus);
    now = 5_000;
    timer.start(reading);
    expect(timer.getState().active?.id).toBe('reading');
    expect(timer.getElapsedMs('focus')).toBe(5_000);
  });

  it('supports overtime, paused stop, display mode, and active block edits', () => {
    let now = 0;
    const timer = new TimerController(() => now);
    timer.start(focus);
    now = 12_000;
    expect(timer.getElapsedMs('focus') - focus.allocationSeconds * 1_000).toBe(2_000);
    timer.setDisplayMode('elapsed');
    timer.syncActiveBlock({ ...focus, name: 'Deep focus', allocationSeconds: 20 });
    timer.pause();
    timer.stop();
    expect(timer.getState().displayMode).toBe('elapsed');
    expect(timer.getState().active).toBeNull();
    expect(timer.getElapsedMs('focus')).toBe(12_000);
  });

  it('edits elapsed time without changing the running or paused phase', () => {
    let now = new Date(2026, 7, 21, 10).getTime();
    const timer = new TimerController(() => now);
    timer.start(focus);
    now += 5_000;
    timer.setElapsedMs('focus', 90_000);
    expect(timer.getElapsedMs('focus')).toBe(90_000);
    expect(timer.getState().active?.phase).toBe('running');
    timer.pause();
    timer.setElapsedMs('focus', 60_000);
    expect(timer.getElapsedMs('focus')).toBe(60_000);
    expect(timer.getState().active?.phase).toBe('paused');
  });

  it('removes both active and inactive presets from current-day timer state', () => {
    let now = new Date(2026, 7, 21, 10).getTime();
    const timer = new TimerController(() => now);
    timer.start(focus);
    now += 5_000;
    timer.start(reading);
    timer.setElapsedMs('reading', 12_000);

    timer.removeBlock('focus');
    expect(timer.getState().active?.id).toBe('reading');
    expect(timer.getState().accumulatedMsByBlock).not.toHaveProperty('focus');

    timer.removeBlock('reading');
    expect(timer.getState().active).toBeNull();
    expect(timer.getState().accumulatedMsByBlock).not.toHaveProperty('reading');
  });

  it('continues a running preset from local midnight and discards prior-day totals', () => {
    let now = new Date(2026, 7, 21, 23, 0).getTime();
    const timer = new TimerController(() => now);
    timer.start(focus);
    now = new Date(2026, 7, 22, 1, 0).getTime();
    const state = timer.getState();
    expect(state.day).toBe('2026-08-22');
    expect(state.accumulatedMsByBlock).toEqual({});
    expect(state.active).toMatchObject({ id: 'focus', phase: 'running', startedAtMs: new Date(2026, 7, 22).getTime() });
    expect(timer.getElapsedMs('focus')).toBe(3_600_000);
  });
});
