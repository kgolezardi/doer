import { DatabaseSync } from 'node:sqlite';
import type {
  AppPreferences, Block, DailyStatus, DomainState, Move, Play, Pursuit, TimerState,
} from '../shared/types';
import { LOCAL_USER_ID, PREFERENCES_ID, TIMER_STATE_ID } from '../shared/constants';

type Row = Record<string, unknown>;

const DEFAULT_PREFERENCES: AppPreferences = { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: false };

function asString(value: unknown): string { return String(value); }
function asNullableString(value: unknown): string | null { return value === null ? null : String(value); }
function asNumber(value: unknown): number { return Number(value); }

function base(row: Row) {
  return {
    id: asString(row.id), userId: asString(row.user_id), createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at), deletedAt: asNullableString(row.deleted_at),
  };
}

export class SqliteDatabase {
  readonly connection: DatabaseSync;

  constructor(path: string) {
    this.connection = new DatabaseSync(path, { timeout: 5_000 });
    this.connection.exec('PRAGMA foreign_keys = ON');
    this.connection.exec('PRAGMA journal_mode = WAL');
    this.connection.exec('PRAGMA synchronous = NORMAL');
    this.migrate();
  }

  close(): void { if (this.connection.isOpen) this.connection.close(); }

  private migrate(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      ) STRICT;
    `);
    const versionOne = this.connection.prepare('SELECT version FROM schema_migrations WHERE version = 1').get();
    if (!versionOne) this.transaction(() => {
      this.connection.exec(`
        CREATE TABLE pursuits (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          name TEXT NOT NULL, sort_order INTEGER NOT NULL, archived_at TEXT
        ) STRICT;
        CREATE TABLE plays (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          pursuit_id TEXT NOT NULL REFERENCES pursuits(id), text TEXT NOT NULL,
          bucket TEXT NOT NULL CHECK(bucket IN ('now','later','played')), sort_order INTEGER NOT NULL,
          now_sort_order INTEGER, recurrence TEXT CHECK(recurrence IS NULL OR recurrence = 'daily'), completed_on TEXT
        ) STRICT;
        CREATE TABLE moves (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          pursuit_id TEXT NOT NULL REFERENCES pursuits(id), day TEXT NOT NULL, text TEXT NOT NULL, sort_order INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE daily_statuses (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          pursuit_id TEXT NOT NULL REFERENCES pursuits(id), day TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('thought','moved'))
        ) STRICT;
        CREATE UNIQUE INDEX daily_status_active ON daily_statuses(user_id, pursuit_id, day) WHERE deleted_at IS NULL;
        CREATE TABLE blocks (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          name TEXT NOT NULL, allocation_seconds INTEGER NOT NULL CHECK(allocation_seconds >= 60), sort_order INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE preferences (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          appearance TEXT NOT NULL CHECK(appearance IN ('dark','light')),
          color_theme TEXT NOT NULL CHECK(color_theme IN ('ember','saffron','moss','cornflower'))
        ) STRICT;
        CREATE TABLE timer_state (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          day TEXT NOT NULL, active_block_id TEXT REFERENCES blocks(id),
          active_phase TEXT CHECK(active_phase IS NULL OR active_phase IN ('running','paused')),
          started_at_ms INTEGER, display_mode TEXT NOT NULL CHECK(display_mode IN ('remaining','elapsed')), revision INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE timer_totals (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
          day TEXT NOT NULL, block_id TEXT NOT NULL REFERENCES blocks(id), elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms >= 0),
          UNIQUE(user_id, day, block_id)
        ) STRICT;
      `);
      this.connection.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(1, new Date().toISOString());
    });
    const versionTwo = this.connection.prepare('SELECT version FROM schema_migrations WHERE version = 2').get();
    if (!versionTwo) this.transaction(() => {
      this.connection.exec(`
        CREATE TABLE app_metadata (
          id INTEGER PRIMARY KEY CHECK(id = 1),
          data_revision INTEGER NOT NULL CHECK(data_revision >= 0)
        ) STRICT;
        INSERT INTO app_metadata(id, data_revision) VALUES (1, 0);
      `);
      this.connection.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(2, new Date().toISOString());
    });
    const versionThree = this.connection.prepare('SELECT version FROM schema_migrations WHERE version = 3').get();
    if (!versionThree) this.transaction(() => {
      this.connection.exec(`
        ALTER TABLE preferences ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 0
          CHECK(onboarding_completed IN (0, 1));
      `);
      this.connection.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(3, new Date().toISOString());
    });
  }

  transaction<T>(operation: () => T): T {
    this.connection.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.connection.exec('COMMIT');
      return result;
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }

  write<T>(operation: () => T): T {
    return this.transaction(() => {
      const result = operation();
      this.connection.prepare('UPDATE app_metadata SET data_revision = data_revision + 1 WHERE id = 1').run();
      return result;
    });
  }

  loadDomainState(today: string): DomainState {
    const pursuits = this.loadPursuits();
    const plays = this.loadPlays();
    const moves = this.connection.prepare('SELECT * FROM moves').all().map((raw) => {
      const row = raw as Row;
      return { ...base(row), pursuitId: asString(row.pursuit_id), day: asString(row.day), text: asString(row.text), sortOrder: asNumber(row.sort_order) } satisfies Move;
    });
    const statuses = this.connection.prepare('SELECT * FROM daily_statuses').all().map((raw) => {
      const row = raw as Row;
      return { ...base(row), pursuitId: asString(row.pursuit_id), day: asString(row.day), status: asString(row.status) as DailyStatus['status'] } satisfies DailyStatus;
    });
    const blocks = this.connection.prepare('SELECT * FROM blocks').all().map((raw) => {
      const row = raw as Row;
      return { ...base(row), name: asString(row.name), allocationSeconds: asNumber(row.allocation_seconds), sortOrder: asNumber(row.sort_order) } satisfies Block;
    });
    const earliest = this.connection.prepare(`
      SELECT MIN(day) AS day FROM (
        SELECT day FROM moves WHERE deleted_at IS NULL
        UNION ALL
        SELECT day FROM daily_statuses WHERE deleted_at IS NULL
      ) WHERE day <= ?
    `).get(today) as Row;
    const metadata = this.connection.prepare('SELECT data_revision FROM app_metadata WHERE id = 1').get() as Row;
    return {
      revision: asNumber(metadata.data_revision), today,
      earliestRecordedDay: earliest.day ? asString(earliest.day) : today,
      pursuits, plays, moves, statuses, blocks,
    };
  }

  loadPursuits(): Pursuit[] {
    return this.connection.prepare('SELECT * FROM pursuits').all().map((raw) => {
      const row = raw as Row;
      return { ...base(row), name: asString(row.name), sortOrder: asNumber(row.sort_order), archivedAt: asNullableString(row.archived_at) } satisfies Pursuit;
    });
  }

  loadPlays(): Play[] {
    return this.connection.prepare('SELECT * FROM plays').all().map((raw) => {
      const row = raw as Row;
      return {
        ...base(row), pursuitId: asString(row.pursuit_id), text: asString(row.text), bucket: asString(row.bucket) as Play['bucket'],
        sortOrder: asNumber(row.sort_order), nowSortOrder: row.now_sort_order === null ? null : asNumber(row.now_sort_order),
        recurrence: asNullableString(row.recurrence) as Play['recurrence'], completedOn: asNullableString(row.completed_on),
      } satisfies Play;
    });
  }

  private replaceDomainWithinTransaction(data: DomainState): void {
    this.connection.exec('DELETE FROM timer_totals; DELETE FROM timer_state; DELETE FROM plays; DELETE FROM moves; DELETE FROM daily_statuses; DELETE FROM blocks; DELETE FROM pursuits;');
    const pursuitStatement = this.connection.prepare('INSERT INTO pursuits VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const item of data.pursuits) pursuitStatement.run(item.id, item.userId, item.createdAt, item.updatedAt, item.deletedAt, item.name, item.sortOrder, item.archivedAt);
    const playStatement = this.connection.prepare('INSERT INTO plays VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const item of data.plays) playStatement.run(item.id, item.userId, item.createdAt, item.updatedAt, item.deletedAt, item.pursuitId, item.text, item.bucket, item.sortOrder, item.nowSortOrder, item.recurrence, item.completedOn);
    const moveStatement = this.connection.prepare('INSERT INTO moves VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const item of data.moves) moveStatement.run(item.id, item.userId, item.createdAt, item.updatedAt, item.deletedAt, item.pursuitId, item.day, item.text, item.sortOrder);
    const statusStatement = this.connection.prepare('INSERT INTO daily_statuses VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const item of data.statuses) statusStatement.run(item.id, item.userId, item.createdAt, item.updatedAt, item.deletedAt, item.pursuitId, item.day, item.status);
    const blockStatement = this.connection.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const item of data.blocks) blockStatement.run(item.id, item.userId, item.createdAt, item.updatedAt, item.deletedAt, item.name, item.allocationSeconds, item.sortOrder);
  }

  loadPreferences(): AppPreferences {
    const raw = this.connection.prepare('SELECT appearance, color_theme, onboarding_completed FROM preferences WHERE deleted_at IS NULL LIMIT 1').get() as Row | undefined;
    return raw ? {
      appearance: asString(raw.appearance) as AppPreferences['appearance'],
      colorTheme: asString(raw.color_theme) as AppPreferences['colorTheme'],
      onboardingCompleted: asNumber(raw.onboarding_completed) === 1,
    } : { ...DEFAULT_PREFERENCES };
  }

  savePreferences(preferences: AppPreferences): void {
    const now = new Date().toISOString();
    this.connection.prepare(`
      INSERT INTO preferences(id, user_id, created_at, updated_at, deleted_at, appearance, color_theme, onboarding_completed)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, deleted_at=NULL,
        appearance=excluded.appearance, color_theme=excluded.color_theme,
        onboarding_completed=excluded.onboarding_completed
    `).run(PREFERENCES_ID, LOCAL_USER_ID, now, now, preferences.appearance, preferences.colorTheme, preferences.onboardingCompleted ? 1 : 0);
  }

  loadTimer(today: string): TimerState {
    const raw = this.connection.prepare('SELECT * FROM timer_state WHERE id = ?').get(TIMER_STATE_ID) as Row | undefined;
    if (!raw) return { day: today, active: null, accumulatedMsByBlock: {}, displayMode: 'remaining', revision: 0 };
    const totals: Record<string, number> = {};
    for (const result of this.connection.prepare('SELECT block_id, elapsed_ms FROM timer_totals WHERE day = ? AND deleted_at IS NULL').all(asString(raw.day))) {
      const row = result as Row; totals[asString(row.block_id)] = asNumber(row.elapsed_ms);
    }
    const blockId = asNullableString(raw.active_block_id);
    const block = blockId ? this.connection.prepare('SELECT id, name, allocation_seconds FROM blocks WHERE id = ? AND deleted_at IS NULL').get(blockId) as Row | undefined : undefined;
    return {
      day: asString(raw.day),
      active: block ? {
        id: asString(block.id), name: asString(block.name), allocationSeconds: asNumber(block.allocation_seconds),
        phase: asString(raw.active_phase) as 'running' | 'paused', startedAtMs: raw.started_at_ms === null ? null : asNumber(raw.started_at_ms),
      } : null,
      accumulatedMsByBlock: totals,
      displayMode: asString(raw.display_mode) as TimerState['displayMode'], revision: asNumber(raw.revision),
    };
  }

  saveTimer(timer: TimerState): void {
    this.transaction(() => this.saveTimerWithinTransaction(timer));
  }

  private saveTimerWithinTransaction(timer: TimerState): void {
    const now = new Date().toISOString();
    this.connection.exec('DELETE FROM timer_totals; DELETE FROM timer_state;');
    this.connection.prepare('INSERT INTO timer_state VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)')
      .run(TIMER_STATE_ID, LOCAL_USER_ID, now, now, timer.day, timer.active?.id ?? null, timer.active?.phase ?? null, timer.active?.startedAtMs ?? null, timer.displayMode, timer.revision);
    const statement = this.connection.prepare('INSERT INTO timer_totals VALUES (?, ?, ?, ?, NULL, ?, ?, ?)');
    for (const [blockId, elapsedMs] of Object.entries(timer.accumulatedMsByBlock)) {
      statement.run(crypto.randomUUID(), LOCAL_USER_ID, now, now, timer.day, blockId, Math.max(0, Math.round(elapsedMs)));
    }
  }

  replaceFromBackup(data: DomainState, preferences: AppPreferences, timer: TimerState): void {
    this.transaction(() => {
      this.replaceDomainWithinTransaction(data);
      this.connection.exec('DELETE FROM preferences');
      const now = new Date().toISOString();
      this.connection.prepare(`
        INSERT INTO preferences(id, user_id, created_at, updated_at, deleted_at, appearance, color_theme, onboarding_completed)
        VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
      `).run(PREFERENCES_ID, LOCAL_USER_ID, now, now, preferences.appearance, preferences.colorTheme, preferences.onboardingCompleted ? 1 : 0);
      this.saveTimerWithinTransaction(timer);
      this.connection.prepare('UPDATE app_metadata SET data_revision = data_revision + 1 WHERE id = 1').run();
    });
  }
}
