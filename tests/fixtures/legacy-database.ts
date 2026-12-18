import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import type { AppPreferences, DomainState, TimerState } from '../../src/shared/types';

/** Frozen pre-workspace format. Never used by application code. */
export function createLegacyDatabase(filename: string, data: DomainState, preferences: AppPreferences, timer: TimerState, version: 1 | 2 | 3 = 3): Database.Database {
  const db = new Database(filename);
  db.exec(readFileSync('tests/fixtures/legacy-schema.sql', 'utf8'));
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;');
  for (let v = 1; v <= version; v++) db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(v, '2026-08-12T12:00:00.000Z');
  if (version >= 2) db.exec("CREATE TABLE app_metadata (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT; INSERT INTO app_metadata VALUES ('domain_revision', 12);");
  if (version >= 3) db.exec('ALTER TABLE preferences ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 0;');
  const columns = {
    pursuits: 'name sort_order archived_at', plays: 'pursuit_id text bucket sort_order now_sort_order recurrence completed_on',
    moves: 'pursuit_id day text sort_order', daily_statuses: 'pursuit_id day status', blocks: 'name allocation_seconds sort_order',
  };
  for (const [table, fields] of Object.entries(columns)) {
    const keys = ['id', 'user_id', 'created_at', 'updated_at', 'deleted_at', ...fields.split(' ')];
    const insert = db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`);
    const rows = data[table === 'daily_statuses' ? 'statuses' : table as 'pursuits' | 'plays' | 'moves' | 'blocks'];
    for (const row of rows) insert.run(...keys.map(key => (row as unknown as Record<string, unknown>)[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())]));
  }
  const stamp = ['00000000-0000-4000-8000-000000000001', '2026-08-12T12:00:00.000Z', '2026-08-12T12:00:00.000Z', null];
  const prefValues: Array<string | number | null> = ['00000000-0000-4006-8000-000000000001', ...stamp, preferences.appearance, preferences.colorTheme];
  if (version >= 3) prefValues.push(Number(preferences.onboardingCompleted));
  db.prepare(`INSERT INTO preferences VALUES (${prefValues.map(() => '?').join(',')})`).run(...prefValues);
  db.prepare('INSERT INTO timer_state VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('00000000-0000-4007-8000-000000000001', ...stamp, timer.day, timer.active?.id ?? null, timer.active?.phase ?? null, timer.active?.startedAtMs ?? null, timer.displayMode, timer.revision);
  for (const [blockId, elapsed] of Object.entries(timer.accumulatedMsByBlock)) db.prepare('INSERT INTO timer_totals VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), ...stamp, timer.day, blockId, elapsed);
  return db;
}
