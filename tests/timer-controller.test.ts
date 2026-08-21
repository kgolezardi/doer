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
    expect(timer.getSnapshot().active?.id).toBe('reading');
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
    expect(timer.getSnapshot().displayMode).toBe('elapsed');
    expect(timer.getSnapshot().active).toBeNull();
    expect(timer.getElapsedMs('focus')).toBe(12_000);
  });
});
