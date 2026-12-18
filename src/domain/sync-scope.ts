import type { DomainState } from '../shared/types';
import { decodeRow, entityTables, rowsOf, stateKey, protocolLimits, jsonBytes, stable, type CloudSnapshot, type EntityRow, type Mutation, type ReadScope } from '../shared/sync';

/** Both sides derive the same minimal read selectors from command intent. */
export function mutationScopes(data: CloudSnapshot['data'], mutation: Pick<Mutation, 'command' | 'changes'>): ReadScope[] {
  const scopes: ReadScope[] = [];
  const add = (scope: ReadScope) => { if (!scopes.some(s => stable(s) === stable(scope))) scopes.push(scope); };
  const c = mutation.command;
  const targetId = 'id' in c ? c.id : undefined;
  const target = entityTables.flatMap(t => rowsOf(data, t)).find(row => row.id === targetId);
  const id = (table: ReadScope['table'], value: string | undefined) => { if (value) add({ table, id: value }); };
  const playList = (bucket: string) => { if (target) add({ table: 'plays', pursuitId: String(target.pursuit_id), bucket }); };
  const globalNow = () => add({ table: 'plays', bucket: 'now' });
  switch (c.type) {
    case 'mergeLocal': case 'bootstrapRows': break;
    case 'createPursuit': add({ table: 'pursuits', archived: false }); break;
    case 'renamePursuit': case 'deletePursuit': id('pursuits', c.id); break;
    case 'reorderPursuit': if (target) add({ table: 'pursuits', archived: !!target.archived_at }); break;
    case 'setPursuitArchived': if (target) add({ table: 'pursuits', archived: !!target.archived_at }); add({ table: 'pursuits', archived: c.archived }); break;
    case 'createPlay': add({ table: 'plays', pursuitId: c.pursuitId, bucket: c.bucket }); id('pursuits', c.pursuitId); if (c.bucket === 'now') globalNow(); break;
    case 'updatePlay': case 'setPlayRecurrence': id('plays', c.id); break;
    case 'deletePlay': id('plays', c.id); if (target?.bucket === 'now') globalNow(); break;
    case 'movePlay': case 'reorderPlay': case 'reorderPlayForDay': case 'completePlay': {
      id('plays', c.id);
      if (target) {
        const destination = c.type === 'completePlay' ? 'played' : c.bucket;
        if (!(destination === 'played' && target.recurrence === 'daily')) {
          playList(String(target.bucket)); playList(destination);
          if ((target.bucket === 'now') !== (destination === 'now')) globalNow();
        }
      }
      break;
    }
    case 'reorderNowPlay': globalNow(); id('plays', c.id); break;
    case 'sortNowPlaysByPursuit': globalNow(); add({ table: 'pursuits', all: true }); break;
    case 'createMove': add({ table: 'moves', pursuitId: c.pursuitId, day: c.day }); id('pursuits', c.pursuitId); break;
    case 'updateMove': case 'deleteMove': id('moves', c.id); break;
    case 'setStatus': add({ table: 'daily_statuses', pursuitId: c.pursuitId, day: c.day }); id('pursuits', c.pursuitId); break;
    case 'createBlock': add({ table: 'blocks', all: true }); break;
    case 'updateBlock': case 'deleteBlock': id('blocks', c.id); break;
  }
  for (const change of mutation.changes) {
    id(change.table, change.id);
    for (const row of [change.before, change.after]) if (row?.pursuit_id) id('pursuits', String(row.pursuit_id));
    if (change.table === 'daily_statuses' && change.after) add({ table: 'daily_statuses', pursuitId: String(change.after.pursuit_id), day: String(change.after.day) });
  }
  // Read parents of unchanged list members too, for domain validation.
  for (const scope of [...scopes]) for (const row of rowsOf(data, scope.table).filter(row => matchesScope(row, scope))) if (row.pursuit_id) id('pursuits', String(row.pursuit_id));
  return scopes.sort((a, b) => stable(a).localeCompare(stable(b)));
}
export function matchesScope(row: EntityRow, scope: ReadScope): boolean {
  if (scope.id) return row.id === scope.id;
  if (scope.all) return true;
  return !row.deleted_at && (scope.pursuitId === undefined || row.pursuit_id === scope.pursuitId) && (scope.day === undefined || row.day === scope.day) && (scope.bucket === undefined || row.bucket === scope.bucket) && (scope.archived === undefined || !!row.archived_at === scope.archived);
}
export function scopedBaseline(data: CloudSnapshot['data'], scopes: ReadScope[]): Mutation['base'] {
  return Object.fromEntries(entityTables.map(table => [table, rowsOf(data, table).filter(row => scopes.some(s => s.table === table && matchesScope(row, s)))]));
}
export function baselineData(base: Mutation['base']): DomainState {
  return { today: '2000-01-01', earliestRecordedDay: '2000-01-01', revision: 0, ...Object.fromEntries(entityTables.map(t => [stateKey(t), (base[t] ?? []).map(decodeRow)])) } as DomainState;
}
export function validateV2(mutation: Mutation): void {
  if (mutation.version !== 2 || !Array.isArray(mutation.scopes) || !mutation.base || !Array.isArray(mutation.changes)) throw new Error('Invalid version 2 envelope.');
  if (jsonBytes(mutation) > protocolLimits.mutationBytes || mutation.changes.length > protocolLimits.changes || Object.values(mutation.base).reduce((n, rows) => n + rows.length, 0) > protocolLimits.baselineRows) throw new Error('Mutation exceeds protocol limits. Export or recover this work.');
  const data = baselineData(mutation.base);
  if (stable(mutationScopes(data, mutation)) !== stable(mutation.scopes)) throw new Error('Mutation read scope does not match its command.');
  for (const table of entityTables) for (const row of mutation.base[table] ?? []) if (!mutation.scopes.some(s => s.table === table && matchesScope(row, s))) throw new Error('Baseline contains unrelated records.');
}
export function orderedListsChanged(current: CloudSnapshot['data'], mutation: Mutation): boolean {
  const base = baselineData(mutation.base);
  return (mutation.scopes ?? []).filter(scope => !scope.id && scope.table !== 'daily_statuses').some(scope => {
    // Global Now compares its own rank; pursuit/bucket lists compare bucket rank.
    const fields = scope.table === 'plays' && !scope.pursuitId ? ['id', 'now_sort_order', 'bucket'] : ['id', 'sort_order', 'bucket', 'archived_at'];
    const projection = (data: CloudSnapshot['data']) => rowsOf(data, scope.table).filter(row => matchesScope(row, scope)).map(row => Object.fromEntries(fields.map(k => [k, row[k] ?? null]))).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return stable(projection(base)) !== stable(projection(current));
  });
}
