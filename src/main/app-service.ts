import type { AppCommand, AppCommandResult, AppEvent, AppState } from '../shared/api';
import type {
  AppPreferences, BackupSummary, DoerBackupV1, LocalDate, TimerBlockMeta,
  TimerDisplayMode, TimerState,
} from '../shared/types';
import { BackupService } from './backup-service';
import { SqliteDomainService } from './domain-service';
import { SqliteDatabase } from './sqlite-database';
import { TimerController } from './timer-controller';

interface AppServiceOptions {
  databasePath: string;
  userDataPath: string;
  today: LocalDate;
  clock?: () => number;
}

function inputRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid application command.');
  return value as Record<string, unknown>;
}

export class AppService {
  private readonly database: SqliteDatabase;
  private readonly domain: SqliteDomainService;
  private readonly timer: TimerController;
  private readonly backup: BackupService;
  private preferences: AppPreferences;
  private readonly listeners = new Set<(event: AppEvent) => void>();

  constructor(options: AppServiceOptions) {
    const clock = options.clock ?? Date.now;
    this.database = new SqliteDatabase(options.databasePath);
    this.domain = new SqliteDomainService(this.database, options.today);
    this.preferences = this.database.loadPreferences();
    this.timer = new TimerController(clock, (timer) => {
      this.database.saveTimer(timer);
      this.emit({ type: 'timerChanged', timer });
    }, this.database.loadTimer(options.today));
    this.database.saveTimer(this.timer.getState());
    this.domain.subscribe(() => this.emit({ type: 'domainChanged', domain: this.domain.getData() }));
    this.backup = new BackupService({
      database: this.database,
      domainService: this.domain,
      timer: this.timer,
      userDataPath: options.userDataPath,
      clock,
      getPreferences: () => this.preferences,
      applyPreferences: (preferences) => this.setPreferences(preferences, false),
    });
  }

  bootstrap(): AppState {
    return {
      domain: this.domain.getData(),
      preferences: { ...this.preferences },
      timer: this.timer.getState(),
    };
  }

  subscribe(listener: (event: AppEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispatch<C extends AppCommand>(command: C): Promise<AppCommandResult<C>> {
    return this.dispatchValue(command) as Promise<AppCommandResult<C>>;
  }

  async dispatchFromIpc(value: unknown): Promise<unknown> {
    return this.dispatchValue(value);
  }

  getPreferences(): AppPreferences { return { ...this.preferences }; }
  getTimerState(): TimerState { return this.timer.getState(); }
  getTimerElapsedMs(blockId: string): number { return this.timer.getElapsedMs(blockId); }

  setToday(today: LocalDate): void {
    this.domain.setToday(today);
    this.timer.rollover();
  }

  currentBackup(): DoerBackupV1 { return this.backup.currentBackup(); }
  readBackup(filePath: string): Promise<DoerBackupV1> { return this.backup.readBackup(filePath); }
  exportBackup(filePath: string): Promise<void> { return this.backup.exportBackup(filePath); }
  importBackup(backup: DoerBackupV1): Promise<string> { return this.backup.importBackup(backup); }
  backupSummary(backup: DoerBackupV1): BackupSummary { return this.backup.summary(backup); }
  close(): void { this.database.close(); }

  private async dispatchValue(value: unknown): Promise<unknown> {
    const command = inputRecord(value);
    const type = command.type;
    if (typeof type !== 'string') throw new Error('Application command type must be a string.');

    switch (type) {
      case 'setPreferences': this.setPreferences(this.validatePreferences(command.preferences)); return undefined;
      case 'startTimer': return this.timer.start(this.getBlock(command.blockId));
      case 'pauseTimer': return this.timer.pause();
      case 'resumeTimer': return this.timer.resume();
      case 'stopTimer': return this.timer.stop();
      case 'setTimerDisplayMode': return this.timer.setDisplayMode(this.validateDisplayMode(command.mode));
      case 'setTimerElapsed': {
        const blockId = this.validateBlockId(command.blockId);
        if (typeof command.elapsedMs !== 'number' || !Number.isFinite(command.elapsedMs)) throw new Error('Invalid elapsed timer value.');
        return this.timer.setElapsedMs(blockId, command.elapsedMs);
      }
      default: {
        const { result, deletedBlockId } = await this.domain.executeFromIpc(command);
        if (deletedBlockId) this.timer.removeBlock(deletedBlockId);
        if (type === 'updateBlock' && typeof command.id === 'string') this.timer.syncActiveBlock(this.getBlock(command.id));
        return result;
      }
    }
  }

  private setPreferences(preferences: AppPreferences, persist = true): void {
    this.preferences = { ...preferences };
    if (persist) this.database.savePreferences(this.preferences);
    this.emit({ type: 'preferencesChanged', preferences: { ...this.preferences } });
  }

  private validatePreferences(value: unknown): AppPreferences {
    const preferences = inputRecord(value);
    if (preferences.appearance !== 'dark' && preferences.appearance !== 'light') throw new Error('Unsupported appearance.');
    if (!['ember', 'saffron', 'moss', 'cornflower'].includes(String(preferences.colorTheme))) throw new Error('Unsupported color theme.');
    if (typeof preferences.onboardingCompleted !== 'boolean') throw new Error('Invalid onboarding preference.');
    return preferences as unknown as AppPreferences;
  }

  private validateBlockId(value: unknown): string {
    if (typeof value !== 'string' || !this.domain.getData().blocks.some((item) => item.id === value && !item.deletedAt)) {
      throw new Error('Timer preset does not exist.');
    }
    return value;
  }

  private getBlock(value: unknown): TimerBlockMeta {
    const blockId = this.validateBlockId(value);
    const block = this.domain.getData().blocks.find((item) => item.id === blockId && !item.deletedAt)!;
    return { id: block.id, name: block.name, allocationSeconds: block.allocationSeconds };
  }

  private validateDisplayMode(value: unknown): TimerDisplayMode {
    if (value !== 'remaining' && value !== 'elapsed') throw new Error('Unsupported timer display mode.');
    return value;
  }

  private emit(event: AppEvent): void {
    this.listeners.forEach((listener) => listener(event));
  }
}
