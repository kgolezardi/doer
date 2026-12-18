import { mutationScopes, scopedBaseline } from '../domain/sync-scope';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { mkdir } from 'node:fs/promises';
import { PowerSyncDatabase, Schema, Table, column, type Transaction } from '@powersync/node';
import type { AppPreferences, DomainCommand, DomainState, DoerBackupV1, TimerState } from '../shared/types';
import { dataChanges, decodeRow, encodeRow, entityTables, stateKey, type EntityRow, type EntityTable, type Mutation, type RowChange } from '../shared/sync';
import { applyDomainCommand } from '../domain/commands';
import { LOCAL_USER_ID } from '../shared/constants';

const common = { user_id: column.text, created_at: column.text, updated_at: column.text, deleted_at: column.text };
const definitions = {
  pursuits: { ...common, name: column.text, sort_order: column.integer, archived_at: column.text },
  plays: { ...common, pursuit_id: column.text, text: column.text, bucket: column.text, sort_order: column.integer, now_sort_order: column.integer, recurrence: column.text, completed_on: column.text },
  moves: { ...common, pursuit_id: column.text, day: column.text, text: column.text, sort_order: column.integer },
  daily_statuses: { ...common, pursuit_id: column.text, day: column.text, status: column.text },
  blocks: { ...common, name: column.text, allocation_seconds: column.integer, sort_order: column.integer },
};
export const defaultPreferences: AppPreferences = { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: false };
export const emptyTimer = (day: string): TimerState => ({ day, active: null, accumulatedMsByBlock: {}, displayMode: 'remaining', revision: 0 });
export const emptyDomain = (today: string): DomainState => ({ today, earliestRecordedDay: today, revision: 0, pursuits: [], plays: [], moves: [], statuses: [], blocks: [] });

export class WorkspaceDatabase {
  readonly db: PowerSyncDatabase;
  private tail: Promise<unknown> = Promise.resolve();
  private revision = 0;
  private constructor(readonly filename: string, readonly userId: string | null) {
    const tables = Object.fromEntries(entityTables.map(name => [name, new Table(definitions[name], {
      localOnly: !userId, trackMetadata: !!userId, trackPrevious: !!userId,
    })]));
    this.db = new PowerSyncDatabase({
      schema: new Schema({ ...tables,
        local_settings: new Table({ value: column.text }, { localOnly: true }),
        account_settings: new Table({ user_id: column.text, timezone: column.text, generation: column.integer, revision: column.integer }),
        sync_conflicts: new Table({ user_id: column.text, payload: column.text, status: column.text }),
      }),
      // The SDK also uses dbFilename as its process-wide sync lock identity.
      // An absolute path keeps separate workspace roots from sharing that lock.
      database: { dbFilename: path.resolve(filename),
        openWorker: (filename, options) => {
          const target = typeof filename === 'string' ? filename.replace('/app.asar/', '/app.asar.unpacked/') : new URL(filename.href.replace('/app.asar/', '/app.asar.unpacked/'));
          return new Worker(target, { ...options, execArgv: [] });
        },
      },
    });
  }
  static async open(filename: string, userId: string | null): Promise<WorkspaceDatabase> {
    await mkdir(path.dirname(filename), { recursive: true });
    const result = new WorkspaceDatabase(filename, userId);
    await result.db.init();
    return result;
  }
  serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation); this.tail = next.catch(() => undefined); return next;
  }
  async setting<T>(key: string, fallback: T): Promise<T> {
    const result = await this.db.getOptional<{ value: string }>('SELECT value FROM local_settings WHERE id = ?', [key]);
    return result ? JSON.parse(result.value) as T : fallback;
  }
  async setSetting(key: string, value: unknown, tx: Pick<Transaction, 'execute'> = this.db): Promise<void> {
    await tx.execute('INSERT OR REPLACE INTO local_settings(id, value) VALUES (?, ?)', [key, JSON.stringify(value)]);
  }
  async deleteSetting(key: string): Promise<void> { await this.db.execute('DELETE FROM local_settings WHERE id = ?', [key]); }
  async pendingMutation(metadata: string): Promise<Mutation> {
    const record = JSON.parse(metadata) as Mutation & { mutationId?: string };
    const mutation = record.mutationId ? await this.setting<Mutation | null>(`mutation:${record.mutationId}`, null) : record;
    if (mutation) {
      const submitted = await this.setting<Mutation | null>(`wire:${mutation.id}`, null);
      if (submitted) return submitted;
      // A fresh account may accept local edits before its first metadata response.
      // Bind once, before any request; the durable wire copy freezes all later retries.
      if (mutation.version === 2 && mutation.generation === 0) {
        const generation = await this.generation();
        if (generation > 0) { mutation.generation = generation; await this.setSetting(`mutation:${mutation.id}`, mutation); }
      }
    }
    if (!mutation?.changes) throw new Error('Pending work is missing its recovery record.');
    return mutation;
  }
  load(today: string): Promise<DomainState> { return this.serial(() => this.readState(today)); }
  private async readState(today: string): Promise<DomainState> {
    return this.db.readTransaction(async tx => {
      const data = emptyDomain(today);
      for (const table of entityTables) {
        const rows = await tx.getAll<EntityRow>(`SELECT * FROM ${table} ORDER BY id`);
        Object.assign(data, { [stateKey(table)]: rows.map(decodeRow) });
      }
      const days = [...data.moves, ...data.statuses].filter(x => !x.deletedAt && x.day <= today).map(x => x.day).sort();
      data.earliestRecordedDay = days[0] ?? today; data.revision = ++this.revision;
      return data;
    });
  }
  async execute(command: DomainCommand, today: string): Promise<unknown> {
    return this.serial(async () => {
      const before = await this.readState(today);
      const { data, result } = applyDomainCommand(before, command, { userId: this.userId ?? LOCAL_USER_ID, id: crypto.randomUUID(), now: new Date().toISOString() });
      await this.persist(before, data, command); return result;
    });
  }
  private async persist(before: DomainState, after: DomainState, command: Mutation['command'], explicitChanges?: RowChange[], progress?: string): Promise<void> {
    const changes = explicitChanges ?? dataChanges(before, after);
    if (!changes.length) return;
    const mutation: Mutation = {
      version: 2, id: crypto.randomUUID(), deviceId: await this.deviceId(), generation: await this.generation(), command, changes,
      base: {},
    };
    mutation.scopes = mutationScopes(before, mutation);
    mutation.base = scopedBaseline(before, mutation.scopes);
    await this.db.writeTransaction(async tx => {
      if (progress) await this.setSetting(progress, true, tx);
      if (this.userId) await this.setSetting(`mutation:${mutation.id}`, mutation, tx);
      for (const change of changes) await this.put(tx, change.table, change.id, change.after, mutation);
    });
  }
  private async put(tx: Pick<Transaction, 'execute'>, table: EntityTable, id: string, row: EntityRow | null, mutation?: Mutation): Promise<void> {
    if (!row) { await tx.execute(`DELETE FROM ${table} WHERE id = ?`, [id]); return; }
    const fields = ['id', ...Object.keys(definitions[table])];
    const metadata = this.userId && mutation;
    if (metadata) fields.push('_metadata');
    // Existing rows must generate PATCH operations, preserving PowerSync's previous-value tracking.
    const { rows } = await tx.execute(`SELECT id FROM ${table} WHERE id = ?`, [id]);
    const values = fields.map(f => f === '_metadata' ? JSON.stringify({ mutationId: mutation!.id }) : row[f] ?? null);
    if (rows?.length) {
      await tx.execute(`UPDATE ${table} SET ${fields.slice(1).map(f => `${f} = ?`).join(', ')} WHERE id = ?`, [...values.slice(1), id]);
    } else await tx.execute(`INSERT INTO ${table} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`, values);
  }
  async pruneResolvedCandidates(): Promise<void> {
    const markers = await this.setting<Array<{ mutationId: string; conflictId: string; targets: string[] }>>('conflictBlocks', []);
    const retained: typeof markers = [];
    for (const marker of markers) {
      const row = await this.db.getOptional<{ status: string }>('SELECT status FROM sync_conflicts WHERE id=?', [marker.conflictId]);
      if (row?.status === 'resolved') await this.deleteSetting(`recovery:${marker.mutationId}`);
      else retained.push(marker);
    }
    if (retained.length !== markers.length) await this.setSetting('conflictBlocks', retained);
  }
  async deviceId(): Promise<string> {
    const existing = await this.setting<string | null>('deviceId', null);
    if (existing) return existing;
    const id = crypto.randomUUID(); await this.setSetting('deviceId', id); return id;
  }
  async generation(): Promise<number> {
    const remote = await this.db.getOptional<{ generation: number }>('SELECT generation FROM account_settings LIMIT 1');
    return this.setting('generation', remote?.generation ?? 0);
  }
  async merge(data: DoerBackupV1['data'], today: string, transferId = 'default', step: (operation: () => Promise<void>) => Promise<void> = operation => operation()): Promise<void> {
    let current = await this.load(today);
    // Parent tables are queued first. Independent imported rows must not be
    // discarded when a colliding UUID elsewhere needs manual resolution.
    for (const table of entityTables) for (const incoming of data[stateKey(table)]) await step(() => this.serial(async () => {
      const progress = `transfer:${transferId}:${table}:${incoming.id}`;
      if (await this.setting(progress, false)) return;
      const owned = { ...incoming, userId: this.userId ?? LOCAL_USER_ID };
      const next = { ...current, [stateKey(table)]: [...current[stateKey(table)].filter(row => row.id !== owned.id), owned] };
      await this.persist(current, next, { type: 'bootstrapRows' }, [{ table, id: owned.id, before: null, after: encodeRow(owned) }], progress);
      current = next;
    }));
  }
  async replaceLocal(data: DoerBackupV1['data'], today: string): Promise<void> {
    if (this.userId) throw new Error('Account data must be restored through the cloud restore endpoint.');
    await this.serial(async () => {
      const before = await this.readState(today);
      await this.persist(before, { ...before, ...data }, { type: 'mergeLocal' });
    });
  }
  async close(): Promise<void> { await this.tail; await this.db.close(); }
}
