import Database from 'better-sqlite3';
import { access, rename, rm } from 'node:fs/promises';
import type { AppPreferences, DomainState, TimerState } from '../shared/types';
import { decodeRow, entityTables, stateKey, type EntityRow } from '../shared/sync';
import { defaultPreferences, emptyDomain, emptyTimer, type WorkspaceDatabase } from './workspace-database';

async function exists(filename: string): Promise<boolean> {
  try { await access(filename); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Read the historical file format without migrating or writing to the source. */
function readSnapshot(filename: string, today: string) {
  const database = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    const data: DomainState = emptyDomain(today);
    for (const table of entityTables) {
      const rows = database.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as EntityRow[];
      Object.assign(data, { [stateKey(table)]: rows.map(decodeRow) });
    }
    const days = [...data.moves, ...data.statuses].filter(row => !row.deletedAt && row.day <= today).map(row => row.day).sort();
    data.earliestRecordedDay = days[0] ?? today;

    // Schema versions 1 and 2 predate onboarding_completed; app_metadata is unused.
    const preferencesRow = database.prepare('SELECT * FROM preferences WHERE deleted_at IS NULL LIMIT 1').get() as {
      appearance: AppPreferences['appearance']; color_theme: AppPreferences['colorTheme']; onboarding_completed?: number;
    } | undefined;
    const preferences: AppPreferences = preferencesRow ? {
      appearance: preferencesRow.appearance,
      colorTheme: preferencesRow.color_theme,
      onboardingCompleted: preferencesRow.onboarding_completed === 1,
    } : { ...defaultPreferences };

    const timer = emptyTimer(today);
    const timerRow = database.prepare('SELECT * FROM timer_state WHERE deleted_at IS NULL LIMIT 1').get() as {
      day: string; active_block_id: string | null; active_phase: 'running' | 'paused' | null;
      started_at_ms: number | null; display_mode: TimerState['displayMode']; revision: number;
    } | undefined;
    if (timerRow) {
      timer.day = timerRow.day; timer.displayMode = timerRow.display_mode; timer.revision = timerRow.revision;
      const block = data.blocks.find(row => row.id === timerRow.active_block_id && !row.deletedAt);
      if (block && timerRow.active_phase) timer.active = {
        id: block.id, name: block.name, allocationSeconds: block.allocationSeconds,
        phase: timerRow.active_phase, startedAtMs: timerRow.started_at_ms,
      };
      const liveBlocks = new Set(data.blocks.filter(row => !row.deletedAt).map(row => row.id));
      const totals = database.prepare('SELECT block_id, elapsed_ms FROM timer_totals WHERE day = ? AND deleted_at IS NULL').all(timerRow.day) as Array<{ block_id: string; elapsed_ms: number }>;
      for (const row of totals) if (liveBlocks.has(row.block_id)) timer.accumulatedMsByBlock[row.block_id] = row.elapsed_ms;
    }
    return { data, preferences, timer };
  } finally { database.close(); }
}

/** One-way compatibility adapter; all normal persistence uses WorkspaceDatabase. */
export async function migrateLegacy(legacyPath: string, workspace: WorkspaceDatabase, today: string): Promise<void> {
  if (await workspace.setting('legacyMigrated', false)) return;
  const backupPath = `${legacyPath}.phase4-backup`;
  if (!await exists(backupPath)) {
    if (!await exists(legacyPath)) { await workspace.setSetting('legacyMigrated', true); return; }
    const source = new Database(legacyPath, { readonly: true, fileMustExist: true });
    const temporary = `${backupPath}.${crypto.randomUUID()}.tmp`;
    try {
      // SQLite's backup API includes committed WAL data without checkpointing the source.
      await source.backup(temporary);
      await rename(temporary, backupPath);
    } finally {
      source.close();
      await rm(temporary, { force: true });
    }
  }
  // A retained snapshot is also the restart point after an interrupted migration.
  const { data, preferences, timer } = readSnapshot(backupPath, today);
  await workspace.replaceLocal(data, today);
  await workspace.setSetting('preferences', preferences);
  await workspace.setSetting('timer', timer);
  await workspace.setSetting('legacyMigrated', true);
}
