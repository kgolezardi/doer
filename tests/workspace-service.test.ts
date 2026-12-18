// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudClient } from '../src/main/cloud-client';
import type { WorkspaceService } from '../src/main/workspace-service';
import type { AppEvent } from '../src/shared/api';
import { openLocalService } from './fixtures/local-service';

describe('workspace application service', () => {
  let service: WorkspaceService;
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'doer-service-'));
    service = await openLocalService(directory);
  });
  afterEach(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });

  it('bootstraps the complete renderer state through one application boundary', async () => {
    expect(await service.bootstrap()).toEqual({
      domain: expect.objectContaining({ today: '2026-08-21', pursuits: [], blocks: [] }),
      preferences: { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: false },
      timer: expect.objectContaining({ day: '2026-08-21', active: null }),
      account: expect.objectContaining({ userId: null, configured: false }),
      sync: expect.objectContaining({ phase: 'local', pendingCount: 0 }),
      workspace: { id: 'local', epoch: 1 },
    });
  });

  it('coordinates domain, preferences, and timer changes on the workspace event stream', async () => {
    const events: AppEvent[] = [];
    service.subscribe(event => events.push(event));
    const block = await service.dispatch({ type: 'createBlock', name: 'Focus', allocationSeconds: 3600 });
    await service.dispatch({ type: 'startTimer', blockId: block.id });
    await service.dispatch({ type: 'updateBlock', id: block.id, changes: { name: 'Deep focus', allocationSeconds: 5400 } });
    await service.dispatch({ type: 'setPreferences', preferences: { appearance: 'light', colorTheme: 'moss', onboardingCompleted: true } });
    expect(await service.bootstrap()).toMatchObject({
      preferences: { appearance: 'light', colorTheme: 'moss', onboardingCompleted: true },
      timer: { active: { id: block.id, name: 'Deep focus', allocationSeconds: 5400 } },
    });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'domainChanged', workspace: { id: 'local', epoch: 1 } }),
      expect.objectContaining({ type: 'timerChanged', timer: expect.objectContaining({ active: expect.objectContaining({ name: 'Deep focus' }) }) }),
      expect.objectContaining({ type: 'preferencesChanged', preferences: expect.objectContaining({ colorTheme: 'moss' }) }),
    ]));
    await service.dispatch({ type: 'deleteBlock', id: block.id });
    expect(service.getTimerState().active).toBeNull();
    expect(events).toContainEqual(expect.objectContaining({ type: 'timerChanged', timer: expect.objectContaining({ active: null }) }));
  });

  it('rejects malformed commands without changing data or publishing success', async () => {
    const before = await service.bootstrap();
    const listener = vi.fn(); service.subscribe(listener);
    await expect(service.dispatchFromIpc({ type: 'renamePursuit', id: 'bad', name: 'Rejected' })).rejects.toThrow('id must be a UUID');
    await expect(service.dispatchFromIpc({ type: 'unknownCommand' })).rejects.toThrow('Unsupported domain command');
    await expect(service.dispatchFromIpc({ type: 'startTimer', blockId: 'not-a-block' })).rejects.toThrow('Timer preset does not exist');
    const after = await service.bootstrap();
    expect(after.domain.pursuits).toEqual(before.domain.pursuits);
    expect(after.timer).toEqual(before.timer);
    expect(listener).not.toHaveBeenCalled();
  });

  it('publishes soft deletions through the current command boundary', async () => {
    const pursuit = await service.dispatch({ type: 'createPursuit', name: 'A pursuit' });
    const play = await service.dispatch({ type: 'createPlay', pursuitId: pursuit.id, text: 'A play', bucket: 'now' });
    const events: AppEvent[] = []; service.subscribe(event => events.push(event));
    await service.dispatch({ type: 'deletePlay', id: play.id });
    expect(events).toContainEqual(expect.objectContaining({ type: 'domainChanged', domain: expect.objectContaining({ plays: [expect.objectContaining({ id: play.id, deletedAt: expect.any(String) })] }) }));
  });
  it.each(['setAccountTimezone', 'refreshConflicts', 'previewRestore', 'retrySync'] as const)('keeps local edits and timer actions responsive during delayed %s', async type => {
    const userId = crypto.randomUUID();
    vi.spyOn(CloudClient.prototype, 'verifyCode').mockResolvedValue({ configured: true, userId, email: 'test@example.test', needsSignIn: false, timezone: 'UTC' });
    let release!: (value: unknown) => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    let delaying = false;
    const call = vi.spyOn(CloudClient.prototype, 'call').mockImplementation(async <T>(action: string) => {
      if (delaying && (action !== 'metadata' || type === 'retrySync')) { started(); return new Promise(resolve => { release = value => resolve(value as T); }) as Promise<T>; }
      return { generation: 1, revision: 1, timezone: 'UTC' } as T;
    });
    try {
      await service.dispatch({ type: 'verifyEmailCode', email: 'test@example.test', code: '123456' });
      // Finish initial metadata before exercising a separate slow request.
      await expect.poll(() => Reflect.get(service, 'resumeInFlight')).toBeUndefined();
      const block = await service.dispatch({ type: 'createBlock', name: 'Focus', allocationSeconds: 60 });
      await service.dispatch({ type: 'startTimer', blockId: block.id });
      const backup = await service.currentBackup();
      delaying = true;
      const slow = type === 'setAccountTimezone' ? service.dispatch({ type, timezone: 'Asia/Tokyo' }) : type === 'previewRestore' ? service.dispatch({ type, backup }) : service.dispatch({ type });
      const rejected = slow.catch(error => error);
      await waiting;
      const start = performance.now();
      await Promise.race([
        (async () => { await service.dispatch({ type: 'pauseTimer' }); await service.dispatch({ type: 'createPursuit', name: 'While network is pending' }); })(),
        new Promise((_, reject) => { const timeout = setTimeout(() => reject(new Error('Network blocked the local command queue')), 1000); timeout.unref(); }),
      ]);
      const latency = performance.now() - start;
      expect(latency).toBeLessThan(1000);
      console.info('delayed-network responsiveness', JSON.stringify({ action: type, localWriteAndTimerMs: Math.round(latency) }));
      expect(service.getTimerState().active?.phase).toBe('paused');
      // Invalidate the workspace before delivering the old network response.
      await service.dispatch({ type: 'signOut' });
      release(type === 'refreshConflicts' ? [] : { data: backup.data, generation: 1, revision: 1, timezone: 'Asia/Tokyo' });
      await rejected;
      const state = await service.bootstrap();
      expect(state.workspace.id).toBe('local'); expect(state.account.userId).toBeNull();
      expect(state.account.timezone).not.toBe('Asia/Tokyo');
    } finally { call.mockRestore(); vi.mocked(CloudClient.prototype.verifyCode).mockRestore(); }
  });

});
