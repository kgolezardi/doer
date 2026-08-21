import path from 'node:path';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import type { AppPreferences, DomainState, DoerBackupV1, TimerState } from '../shared/types';
import { parseBackupText, backupSummary, createBackup } from '../shared/backup';
import { toLocalDate } from '../shared/date';
import { SqliteDomainService } from './domain-service';
import { SqliteDatabase } from './sqlite-database';
import { TimerController } from './timer-controller';

interface BackupServiceOptions {
  database: SqliteDatabase;
  domainService: SqliteDomainService;
  timer: TimerController;
  userDataPath: string;
  getPreferences: () => AppPreferences;
  applyPreferences: (preferences: AppPreferences) => void;
  clock?: () => number;
}

export class BackupService {
  private readonly clock: () => number;

  constructor(private readonly options: BackupServiceOptions) {
    this.clock = options.clock ?? Date.now;
  }

  currentBackup(): DoerBackupV1 {
    return createBackup(
      this.options.domainService.getData(), this.options.getPreferences(), this.options.timer.getState(),
      new Date(this.clock()).toISOString(), this.clock(),
    );
  }

  async readBackup(filePath: string): Promise<DoerBackupV1> {
    return parseBackupText(await readFile(filePath, 'utf8'));
  }

  async exportBackup(filePath: string): Promise<void> {
    await writeFile(filePath, `${JSON.stringify(this.currentBackup(), null, 2)}\n`, 'utf8');
  }

  async importBackup(backup: DoerBackupV1): Promise<string> {
    const backupPath = await this.createRecoveryBackup();
    const today = toLocalDate(new Date(this.clock()));
    const data: DomainState = { revision: 0, today, earliestRecordedDay: today, ...structuredClone(backup.data) };
    const timer = this.importedTimer(backup, data, today);
    this.options.database.replaceFromBackup(data, backup.preferences, timer);
    this.options.domainService.refresh();
    this.options.applyPreferences(backup.preferences);
    this.options.timer.replaceState(timer);
    return backupPath;
  }

  summary(backup: DoerBackupV1) { return backupSummary(backup); }

  private importedTimer(backup: DoerBackupV1, data: DomainState, today: string): TimerState {
    if (backup.timer.day !== today) {
      return { day: today, active: null, accumulatedMsByBlock: {}, displayMode: backup.timer.displayMode, revision: 0 };
    }
    const block = data.blocks.find((item) => item.id === backup.timer.activeBlockId && !item.deletedAt);
    return {
      day: today,
      active: block ? { id: block.id, name: block.name, allocationSeconds: block.allocationSeconds, phase: 'paused', startedAtMs: null } : null,
      accumulatedMsByBlock: { ...backup.timer.elapsedMsByBlock },
      displayMode: backup.timer.displayMode,
      revision: 0,
    };
  }

  private async createRecoveryBackup(): Promise<string> {
    const directory = path.join(this.options.userDataPath, 'backups');
    await mkdir(directory, { recursive: true });
    const stamp = new Date(this.clock()).toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(directory, `doer-before-import-${stamp}.json`);
    await this.exportBackup(backupPath);
    const backups = (await readdir(directory)).filter((name) => name.startsWith('doer-before-import-') && name.endsWith('.json')).sort().reverse();
    await Promise.all(backups.slice(10).map((name) => unlink(path.join(directory, name))));
    return backupPath;
  }
}
