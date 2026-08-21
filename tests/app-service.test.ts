// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppService } from '../src/main/app-service';
import type { AppEvent } from '../src/shared/api';

describe('application service', () => {
  let service: AppService;

  beforeEach(() => {
    service = new AppService({
      databasePath: ':memory:', userDataPath: '/tmp', today: '2026-08-21',
      clock: () => new Date(2026, 7, 21, 12).getTime(),
    });
  });

  afterEach(() => service.close());

  it('bootstraps all renderer state through one application boundary', () => {
    expect(service.bootstrap()).toEqual({
      domain: expect.objectContaining({ today: '2026-08-21', pursuits: [], blocks: [] }),
      preferences: { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: false },
      timer: expect.objectContaining({ day: '2026-08-21', active: null }),
    });
  });

  it('coordinates domain, preferences, and timer commands on one event stream', async () => {
    const events: AppEvent[] = [];
    service.subscribe((event) => events.push(event));
    const block = await service.dispatch({ type: 'createBlock', name: 'Focus', allocationSeconds: 3600 });
    await service.dispatch({ type: 'startTimer', blockId: block.id });
    await service.dispatch({ type: 'updateBlock', id: block.id, changes: { name: 'Deep focus', allocationSeconds: 5400 } });
    await service.dispatch({ type: 'setPreferences', preferences: { appearance: 'light', colorTheme: 'moss', onboardingCompleted: true } });

    expect(service.bootstrap()).toMatchObject({
      preferences: { appearance: 'light', colorTheme: 'moss', onboardingCompleted: true },
      timer: { active: { id: block.id, name: 'Deep focus', allocationSeconds: 5400 } },
    });
    expect(events.map((event) => event.type)).toEqual([
      'domainChanged', 'timerChanged', 'domainChanged', 'timerChanged', 'preferencesChanged',
    ]);

    await service.dispatch({ type: 'deleteBlock', id: block.id });
    expect(service.getTimerState().active).toBeNull();
    expect(events.at(-1)).toMatchObject({ type: 'timerChanged', timer: { active: null } });
  });

  it('validates untrusted commands before they reach timer state', async () => {
    const listener = vi.fn();
    service.subscribe(listener);
    await expect(service.dispatchFromIpc({ type: 'startTimer', blockId: 'not-a-block' })).rejects.toThrow('Timer preset does not exist');
    expect(listener).not.toHaveBeenCalled();
  });
});
