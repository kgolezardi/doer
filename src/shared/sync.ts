import type { DomainCommand, DomainState } from './types';

export const entityTables = ['pursuits', 'plays', 'moves', 'daily_statuses', 'blocks'] as const;
export type EntityTable = typeof entityTables[number];
export type EntityRow = Record<string, string | number | null> & { id: string };
export interface RowChange { table: EntityTable; id: string; before: EntityRow | null; after: EntityRow | null }
export interface Mutation {
  version?: 2; id: string; deviceId: string; generation: number; command: DomainCommand | { type: 'mergeLocal' } | { type: 'bootstrapRows' };
  scopes?: ReadScope[];
  changes: RowChange[]; base: Partial<Record<EntityTable, EntityRow[]>>;
}
export interface ReadScope { table: EntityTable; id?: string; pursuitId?: string; day?: string; bucket?: string; archived?: boolean; all?: boolean }
export const protocolLimits = { mutationBytes: 1_048_576, changes: 512, baselineRows: 2048, batchCount: 32, batchBytes: 1_048_576 } as const;
export const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export interface SyncConflict { id: string; mutation: Mutation; reason: string; cloud: RowChange[]; revision: number; status: 'open' | 'resolved' }
export interface MutationOutcome { status: 'applied' | 'conflict' | 'rejected'; revision: number; generation: number; conflictId?: string; message?: string; checkpoint?: string }
export interface AccountState { configured: boolean; userId: string | null; email: string | null; needsSignIn: boolean; timezone: string }
export interface WorkspaceState { id: string; epoch: number }
export interface SyncState {
  phase: 'local' | 'syncing' | 'synced' | 'offline' | 'needsSignIn' | 'conflicts' | 'error';
  pendingCount: number; recoveryCount?: number; lastSyncedAt: string | null; error: string | null; conflicts: SyncConflict[];
}
export interface CloudSnapshot { data: Pick<DomainState, 'pursuits' | 'plays' | 'moves' | 'statuses' | 'blocks'>; generation: number; revision: number; timezone: string }
export interface RestorePreview { id: string; email: string; revision: number; generation: number; localBackupPath: string; cloudBackupPath: string; counts: Record<EntityTable, number> }
export const localAccount = (): AccountState => ({ configured: false, userId: null, email: null, needsSignIn: false, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
export const localSync = (): SyncState => ({ phase: 'local', pendingCount: 0, lastSyncedAt: null, error: null, conflicts: [] });
export const stateKey = (table: EntityTable) => table === 'daily_statuses' ? 'statuses' : table;
const snake = (key: string) => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const camel = (key: string) => key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
export function encodeRow(value: object): EntityRow {
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [snake(key), v])) as EntityRow;
}
export function decodeRow(value: EntityRow): object {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('_') && key !== 'server_revision').map(([key, v]) => [camel(key), v]));
}
export function rowsOf(data: CloudSnapshot['data'], table: EntityTable): EntityRow[] { return data[stateKey(table)].map(encodeRow); }
export function dataChanges(before: CloudSnapshot['data'], after: CloudSnapshot['data']): RowChange[] {
  return entityTables.flatMap(table => {
    const previous = new Map(rowsOf(before, table).map(row => [row.id, row]));
    const next = new Map(rowsOf(after, table).map(row => [row.id, row]));
    return [...new Set([...previous.keys(), ...next.keys()])].flatMap(id => {
      const a = previous.get(id) ?? null, b = next.get(id) ?? null;
      const same = a === b || !!a && !!b && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);
      return same ? [] : [{ table, id, before: a, after: b }];
    });
  });
}

export const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
