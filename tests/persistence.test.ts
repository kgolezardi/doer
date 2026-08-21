// @vitest-environment node
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import seed from '../seed.example.json';
import fullFixture from './fixtures/demo.backup.json';
import { parseBackup, parseBackupText, createBackup } from '../src/shared/backup';
import { SqliteDatabase } from '../src/main/sqlite-database';
import { SqliteDomainService } from '../src/main/domain-service';
import { TimerController } from '../src/main/timer-controller';
import { BackupService } from '../src/main/backup-service';
import type { AppPreferences } from '../src/shared/types';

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

describe('SQLite persistence', () => {
  it('migrates onboarding completion as incomplete for existing databases', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-onboarding-migration-'));
    const databasePath = path.join(directory, 'doer.sqlite3');
    try {
      const existingDatabase = new SqliteDatabase(databasePath);
      existingDatabase.savePreferences({ appearance: 'light', colorTheme: 'moss', onboardingCompleted: true });
      existingDatabase.connection.exec('ALTER TABLE preferences DROP COLUMN onboarding_completed; DELETE FROM schema_migrations WHERE version = 3;');
      existingDatabase.close();

      const migratedDatabase = new SqliteDatabase(databasePath);
      expect(migratedDatabase.loadPreferences()).toEqual({
        appearance: 'light', colorTheme: 'moss', onboardingCompleted: false,
      });
      migratedDatabase.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('migrates an existing version-one database without losing domain data', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-migration-'));
    const databasePath = path.join(directory, 'doer.sqlite3');
    try {
      const firstDatabase = new SqliteDatabase(databasePath);
      const firstService = new SqliteDomainService(firstDatabase, '2026-08-21');
      await firstService.execute({ type: 'createPursuit', name: 'Survives migration' });
      firstDatabase.connection.exec('DROP TABLE app_metadata; DELETE FROM schema_migrations WHERE version = 2;');
      firstDatabase.close();

      const migratedDatabase = new SqliteDatabase(databasePath);
      const migratedData = migratedDatabase.loadDomainState('2026-08-21');
      expect(migratedData.pursuits[0].name).toBe('Survives migration');
      expect(migratedData.revision).toBe(0);
      migratedDatabase.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('persists domain data, preferences, and timer state across reopening', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-sqlite-'));
    const databasePath = path.join(directory, 'doer.sqlite3');
    try {
      const firstDatabase = new SqliteDatabase(databasePath);
      const firstService = new SqliteDomainService(firstDatabase, '2026-08-21');
      expect(firstService.getData().pursuits).toHaveLength(0);
      const pursuit = await firstService.execute({ type: 'createPursuit', name: 'Durable pursuit' });
      const block = await firstService.execute({ type: 'createBlock', name: 'Focus', allocationSeconds: 3600 });
      firstDatabase.savePreferences({ appearance: 'light', colorTheme: 'moss', onboardingCompleted: true });
      firstDatabase.saveTimer({
        day: '2026-08-21', active: { id: block.id, name: block.name, allocationSeconds: block.allocationSeconds, phase: 'running', startedAtMs: 1_000 },
        accumulatedMsByBlock: { [block.id]: 9_000 }, displayMode: 'elapsed', revision: 4,
      });
      firstDatabase.close();

      const secondDatabase = new SqliteDatabase(databasePath);
      const secondService = new SqliteDomainService(secondDatabase, '2026-08-21');
      expect(secondService.getData().pursuits.find((item) => item.id === pursuit.id)?.name).toBe('Durable pursuit');
      expect(secondDatabase.loadPreferences()).toEqual({ appearance: 'light', colorTheme: 'moss', onboardingCompleted: true });
      expect(secondDatabase.loadTimer('2026-08-21')).toMatchObject({
        active: { id: block.id, phase: 'running', startedAtMs: 1_000 }, accumulatedMsByBlock: { [block.id]: 9_000 }, displayMode: 'elapsed',
      });
      secondDatabase.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('does not restore elapsed time for a deleted inactive preset', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-delete-block-'));
    const databasePath = path.join(directory, 'doer.sqlite3');
    try {
      const firstDatabase = new SqliteDatabase(databasePath);
      const service = new SqliteDomainService(firstDatabase, '2026-08-21');
      const focus = await service.execute({ type: 'createBlock', name: 'Focus', allocationSeconds: 3600 });
      const reading = await service.execute({ type: 'createBlock', name: 'Reading', allocationSeconds: 1800 });
      const timer = new TimerController(
        () => new Date(2026, 7, 21, 12).getTime(),
        (state) => firstDatabase.saveTimer(state),
        {
          day: '2026-08-21',
          active: { ...reading, phase: 'paused', startedAtMs: null },
          accumulatedMsByBlock: { [focus.id]: 15_000, [reading.id]: 5_000 },
          displayMode: 'remaining',
          revision: 1,
        },
      );
      firstDatabase.saveTimer(timer.getState());

      const { deletedBlockId } = await service.executeFromIpc({ type: 'deleteBlock', id: focus.id });
      timer.removeBlock(deletedBlockId!);
      firstDatabase.close();

      const reopened = new SqliteDatabase(databasePath);
      expect(reopened.loadTimer('2026-08-21')).toMatchObject({
        active: { id: reading.id }, accumulatedMsByBlock: { [reading.id]: 5_000 },
      });
      expect(reopened.loadTimer('2026-08-21').accumulatedMsByBlock).not.toHaveProperty(focus.id);
      reopened.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('replaces data atomically and creates a readable recovery backup', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'doer-import-'));
    const database = new SqliteDatabase(path.join(directory, 'doer.sqlite3'));
    try {
      const domainService = new SqliteDomainService(database, '2026-08-21');
      await domainService.execute({ type: 'createPursuit', name: 'Before import' });
      const timer = new TimerController(() => new Date(2026, 7, 21, 12).getTime());
      let applied: AppPreferences = { appearance: 'light', colorTheme: 'moss', onboardingCompleted: false };
      const service = new BackupService({
        database, domainService, timer, userDataPath: directory, clock: () => new Date(2026, 7, 21, 12).getTime(),
        getPreferences: () => applied, applyPreferences: (next) => { applied = next; },
      });
      const backupPath = await service.importBackup(parseBackup(seed));
      expect(domainService.getData().pursuits).toHaveLength(11);
      expect(domainService.getData().blocks).toHaveLength(6);
      expect(applied).toEqual({ appearance: 'dark', colorTheme: 'ember', onboardingCompleted: true });
      const backup = parseBackupText(await readFile(backupPath, 'utf8'));
      expect(backup.data.pursuits[0].name).toBe('Before import');
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
