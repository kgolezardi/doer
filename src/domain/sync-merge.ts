import { validateV2, orderedListsChanged } from './sync-scope';
import type { DomainState, DoerBackupV1 } from '../shared/types';
import { dataChanges, decodeRow, entityTables, stable, rowsOf, stateKey, type CloudSnapshot, type EntityRow, type EntityTable, type Mutation, type RowChange } from '../shared/sync';
import { parseBackup } from '../shared/backup';
import { applyDomainCommand, isUuid, parseDomainCommand } from './commands';

export { stable } from '../shared/sync';
const semantic = (row: EntityRow | null) => row && Object.fromEntries(Object.entries(row).filter(([key]) => !['created_at', 'updated_at', 'server_revision'].includes(key)));
export function validateCloudData(data: CloudSnapshot['data']): void {
  parseBackup({ format: 'doer.backup', version: 1, exportedAt: new Date().toISOString(), data: Object.fromEntries(entityTables.map(table => [stateKey(table), data[stateKey(table)]])),
    preferences: { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: false },
    timer: { day: '2000-01-01', activeBlockId: null, phase: null, elapsedMsByBlock: {}, displayMode: 'remaining' },
  });
  const statuses = new Set<string>();
  for (const row of data.statuses.filter(x => !x.deletedAt)) {
    const key = `${row.pursuitId}:${row.day}`;
    if (statuses.has(key)) throw new Error('Only one active daily status is allowed.'); statuses.add(key);
  }
  for (const row of [...data.pursuits, ...data.plays, ...data.moves, ...data.blocks]) {
    if (!row.deletedAt && !('text' in row ? row.text : row.name).trim()) throw new Error('Text cannot be empty.');
    if (row.sortOrder < 0) throw new Error('Invalid ordering.');
  }
}
export interface MergeResult { status: 'applied' | 'conflict' | 'rejected'; changes: RowChange[]; reason?: string }
function normalizeOrder(data: CloudSnapshot['data']): void {
  const groups = new Map<string, Array<{ id: string; sortOrder: number }>>();
  for (const table of ['pursuits', 'plays', 'moves', 'blocks'] as const) {
    for (const row of data[table].filter(x => !x.deletedAt)) {
      const key = table === 'pursuits' ? `p:${Boolean('archivedAt' in row && row.archivedAt)}` : table === 'plays' && 'bucket' in row ? `play:${row.pursuitId}:${row.bucket}` : table === 'moves' && 'day' in row ? `move:${row.pursuitId}:${row.day}` : 'blocks';
      const list = groups.get(key) ?? []; list.push(row); groups.set(key, list);
    }
  }
  for (const list of groups.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)).forEach((row, index) => { row.sortOrder = index; });
  data.plays.filter(x => !x.deletedAt && x.bucket === 'now').sort((a, b) => (a.nowSortOrder ?? Infinity) - (b.nowSortOrder ?? Infinity) || a.id.localeCompare(b.id)).forEach((row, index) => { row.nowSortOrder = index; });
}
export function mergeMutation(snapshot: CloudSnapshot, mutation: Mutation, userId: string): MergeResult {
  const reject = (reason: string): MergeResult => ({ status: 'rejected', changes: [], reason });
  const conflict = (reason: string): MergeResult => ({ status: 'conflict', changes: [], reason });
  if (!mutation || !isUuid(mutation.id) || !isUuid(mutation.deviceId) || !Array.isArray(mutation.changes) || mutation.changes.length > 10000 || !Number.isInteger(mutation.generation) || !mutation.base) return reject('Invalid mutation envelope.');
  if (mutation.generation !== snapshot.generation) return conflict('The account was restored. Recover this older offline work explicitly.');
  const next = structuredClone(snapshot.data);
  try {
    if (mutation.version === 2) validateV2(mutation);
    if (mutation.command?.type !== 'mergeLocal' && mutation.command?.type !== 'bootstrapRows') parseDomainCommand(mutation.command);
    if (mutation.version === 2 && mutation.command.type === 'mergeLocal') return reject('Legacy imports require a version 1 envelope.');
    if (mutation.command.type === 'bootstrapRows' && (mutation.version !== 2 || mutation.changes.some(c => c.before !== null))) return reject('Bootstrap rows must have no common baseline.');
    const seen = new Set<string>();
    for (const change of mutation.changes) {
      if (!entityTables.includes(change.table) || !isUuid(change.id) || seen.has(`${change.table}:${change.id}`)) return reject('Invalid or duplicate mutation target.');
      seen.add(`${change.table}:${change.id}`);
      for (const row of [change.before, change.after]) if (row && (row.user_id !== userId || row.id !== change.id)) return reject('Record ownership cannot be changed.');
      if (!change.after) return reject('Use soft deletion for synchronized records.');
    }
    if (mutation.command.type !== 'mergeLocal' && mutation.command.type !== 'bootstrapRows') {
      const base = { ...structuredClone(snapshot.data), today: '2000-01-01', earliestRecordedDay: '2000-01-01', revision: 0 } as DomainState;
      for (const [table, rows] of Object.entries(mutation.base)) {
        if (!entityTables.includes(table as EntityTable) || !Array.isArray(rows)) return reject('Invalid mutation baseline.');
        Object.assign(base, { [stateKey(table as EntityTable)]: rows.map(decodeRow) });
      }
      const created = mutation.changes.find(x => !x.before)?.after;
      const stamp = mutation.changes[0]?.after?.updated_at;
      if (typeof stamp !== 'string') return reject('Mutation timestamp is missing.');
      const expected = applyDomainCommand(base, mutation.command, { id: created?.id ?? mutation.id, userId, now: stamp });
      if (stable(dataChanges(base, expected.data)) !== stable(mutation.changes)) return reject('Mutation does not match its domain command.');
    }
    if (mutation.version === 2 && mutation.command.type !== 'bootstrapRows' && orderedListsChanged(snapshot.data, mutation)) return conflict('This ordered list changed on another client.');
    if (mutation.version !== 2 && /reorder|sortNow|Archived/.test(mutation.command.type)) {
      for (const table of new Set(mutation.changes.map(x => x.table))) {
        const projection = (rows: EntityRow[]) => rows.map(row => Object.fromEntries(['id', 'sort_order', 'now_sort_order', 'bucket', 'archived_at', 'deleted_at'].map(k => [k, row[k] ?? null]))).sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (stable(projection(rowsOf(snapshot.data, table))) !== stable(projection(mutation.base[table] ?? []))) return conflict('This ordered list changed on another client.');
      }
    }
    for (const change of mutation.changes) {
      if (mutation.command.type !== 'mergeLocal' && mutation.command.type !== 'bootstrapRows' && change.after?.pursuit_id && !change.after.deleted_at) {
        const parent = snapshot.data.pursuits.find(p => p.id === change.after!.pursuit_id);
        if (parent?.deletedAt) return conflict('The parent pursuit was deleted on another client.');
      }
      const key = stateKey(change.table);
      const candidates = rowsOf(next, change.table);
      let current = candidates.find(x => x.id === change.id) ?? null;
      const originalId = change.id;
      if (change.table === 'daily_statuses' && change.after && !change.after.deleted_at) {
        current ??= candidates.find(x => !x.deleted_at && x.pursuit_id === change.after!.pursuit_id && x.day === change.after!.day) ?? null;
      }
      const desired = { ...change.after! };
      if (current && current.id !== desired.id) desired.id = current.id;
      let merged: EntityRow;
      if (!current) {
        if (change.before) return conflict('This record no longer exists in the account.');
        merged = desired;
      } else if (!change.before) {
        if (stable(semantic(current)) !== stable(semantic(desired))) return conflict('Local and cloud records have different content without a common baseline.');
        continue;
      } else {
        const baseline = change.before;
        const fields = Object.keys(desired).filter(k => !['id', 'user_id', 'created_at', 'updated_at'].includes(k) && stable(desired[k]) !== stable(baseline[k]));
        const group = ['bucket', 'completed_on', 'recurrence', 'sort_order', 'now_sort_order'];
        if (fields.includes('deleted_at') || current.deleted_at !== baseline.deleted_at) {
          if (stable(semantic(current)) !== stable(semantic(baseline)) && stable(semantic(current)) !== stable(semantic(desired))) return conflict('A deletion conflicts with an edit.');
        }
        if (change.table === 'plays' && fields.some(k => group.includes(k)) && group.some(k => stable(current![k]) !== stable(baseline[k]) && stable(current![k]) !== stable(desired[k]))) return conflict('Play completion, recurrence, or ordering changed on another client.');
        for (const field of fields) if (stable(current[field]) !== stable(baseline[field]) && stable(current[field]) !== stable(desired[field])) return conflict(`Both clients changed ${field.replaceAll('_', ' ')}.`);
        merged = { ...current, updated_at: desired.updated_at };
        for (const field of fields) merged[field] = desired[field];
      }
      Object.assign(next, { [key]: [...next[key].filter(row => row.id !== originalId && row.id !== merged.id), decodeRow(merged)] });
    }
    if (mutation.version !== 2) normalizeOrder(next);
    validateCloudData(next);
    return { status: 'applied', changes: dataChanges(snapshot.data, next) };
  } catch (error) { return reject(error instanceof Error ? error.message : 'Invalid mutation.'); }
}
export function cloudCandidates(snapshot: CloudSnapshot, mutation: Mutation): RowChange[] {
  return mutation.changes.map(change => ({ ...change, after: (entityTables.includes(change.table) ? rowsOf(snapshot.data, change.table) : []).find(x => x.id === change.id || (change.table === 'daily_statuses' && !x.deleted_at && x.pursuit_id === change.after?.pursuit_id && x.day === change.after?.day)) ?? null }));
}
export function restoreOwnedData(backup: DoerBackupV1, userId: string): CloudSnapshot['data'] {
  const data = structuredClone(backup.data);
  for (const table of entityTables) for (const row of data[stateKey(table)]) row.userId = userId;
  validateCloudData(data); return data;
}
