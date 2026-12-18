// @vitest-environment node
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import seed from '../seed.example.json';
import fullFixture from './fixtures/demo.backup.json';
import { parseBackup, parseBackupText, createBackup } from '../src/shared/backup';
import { openLocalService } from './fixtures/local-service';

describe('portable backups', () => {
  it('validates the minimal seed and full multi-day fixture', () => {
    const minimal = parseBackup(seed);
    const full = parseBackup(fullFixture);
    expect(minimal.data).toMatchObject({ moves: [], statuses: [] });
    expect(minimal.data.blocks).toHaveLength(6);
    expect(minimal.preferences.onboardingCompleted).toBe(true);
    expect(full.preferences.onboardingCompleted).toBe(true);
    expect(full.data.moves.length).toBeGreaterThan(60);
    expect(new Set(full.data.moves.map((move) => move.day)).size).toBeGreaterThan(30);
  });

  it('rejects invalid JSON and broken references', () => {
    expect(() => parseBackupText('{nope')).toThrow(/valid JSON/);
    const broken = structuredClone(seed);
    broken.data.plays[0].pursuitId = '00000000-0000-4999-8000-000000000001';
    expect(() => parseBackup(broken)).toThrow(/unknown pursuit/);
  });

  it('materializes a running timer at the export instant', () => {
    const parsed = parseBackup(seed);
    const block = parsed.data.blocks[0];
    const data = {
      revision: 0, today: '2026-08-21', earliestRecordedDay: '2026-08-21', ...parsed.data,
    };
    const portable = createBackup(data, parsed.preferences, {
      day: '2026-08-21', active: { id: block.id, name: block.name, allocationSeconds: block.allocationSeconds, phase: 'running', startedAtMs: 1_000 },
      accumulatedMsByBlock: { [block.id]: 2_000 }, displayMode: 'elapsed', revision: 1,
    }, '2026-08-21T00:00:05.000Z', 5_000);
    expect(portable.timer.elapsedMsByBlock[block.id]).toBe(6_000);
  });
});

describe('workspace persistence', () => {
  it('persists domain data, preferences, and a running timer across reopening', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-persistence-'));
    let now = new Date(2026, 7, 21, 12).getTime();
    let service = await openLocalService(directory, () => now);
    try {
      const pursuit = await service.dispatch({ type: 'createPursuit', name: 'Durable pursuit' });
      const block = await service.dispatch({ type: 'createBlock', name: 'Focus', allocationSeconds: 3600 });
      await service.dispatch({ type: 'setPreferences', preferences: { appearance: 'light', colorTheme: 'moss', onboardingCompleted: true } });
      await service.dispatch({ type: 'startTimer', blockId: block.id });
      now += 9000;
      await service.close();
      service = await openLocalService(directory, () => now);
      expect(await service.bootstrap()).toMatchObject({
        domain: { pursuits: [expect.objectContaining({ id: pursuit.id, name: 'Durable pursuit' })] },
        preferences: { appearance: 'light', colorTheme: 'moss', onboardingCompleted: true },
        timer: { active: { id: block.id, phase: 'running', startedAtMs: now - 9000 } },
      });
      expect(service.getTimerElapsedMs(block.id)).toBe(9000);
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it('does not restore elapsed time for a deleted inactive preset', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-delete-preset-'));
    let service = await openLocalService(directory);
    try {
      const focus = await service.dispatch({ type: 'createBlock', name: 'Focus', allocationSeconds: 3600 });
      const reading = await service.dispatch({ type: 'createBlock', name: 'Reading', allocationSeconds: 1800 });
      await service.dispatch({ type: 'setTimerElapsed', blockId: focus.id, elapsedMs: 15000 });
      await service.dispatch({ type: 'startTimer', blockId: reading.id });
      await service.dispatch({ type: 'pauseTimer' });
      await service.dispatch({ type: 'setTimerElapsed', blockId: reading.id, elapsedMs: 5000 });
      await service.dispatch({ type: 'deleteBlock', id: focus.id });
      await service.close();
      service = await openLocalService(directory);
      expect(service.getTimerState()).toMatchObject({ active: { id: reading.id }, accumulatedMsByBlock: { [reading.id]: 5000 } });
      expect(service.getTimerState().accumulatedMsByBlock).not.toHaveProperty(focus.id);
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it('replaces local data and creates a readable recovery backup', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-import-'));
    const service = await openLocalService(directory);
    try {
      await service.dispatch({ type: 'createPursuit', name: 'Before import' });
      const recovery = await service.importBackup(parseBackup(seed));
      const state = await service.bootstrap();
      expect(state.domain.pursuits).toHaveLength(11);
      expect(state.domain.blocks).toHaveLength(6);
      expect(state.preferences).toEqual({ appearance: 'dark', colorTheme: 'ember', onboardingCompleted: true });
      const backup = parseBackupText(await readFile(recovery, 'utf8'));
      expect(backup.data.pursuits[0].name).toBe('Before import');
    } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
