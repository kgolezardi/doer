import type { CrudTransaction } from '@powersync/node';
import { CloudError, cloudFailure } from '../shared/cloud-error';
import { jsonBytes, protocolLimits, type Mutation, type MutationOutcome } from '../shared/sync';
import { validateV2 } from '../domain/sync-scope';
import type { WorkspaceDatabase } from './workspace-database';

interface BatchResult { id: string; outcome?: MutationOutcome; error?: { message: string; status: number; code: string } }
const targets = (mutation: Mutation) => mutation.changes.map(c => `${c.table}:${c.id}`);
const dependencies = (mutation: Mutation) => [...targets(mutation), ...mutation.changes.flatMap(c => c.after?.pursuit_id ? [`pursuits:${c.after.pursuit_id}`] : [])];

/** SDK acknowledgement removes all preceding transactions: never skip an undurable result. */
export async function uploadQueuedWork(options: {
  store: WorkspaceDatabase; isCurrent: () => boolean;
  call: <T>(action: string, body: object) => Promise<T>;
  apply?: <T>(operation: () => Promise<T>) => Promise<T>;
}): Promise<void> {
  const { store, isCurrent, call } = options;
  const apply = options.apply ?? (<T>(operation: () => Promise<T>) => operation());
  const blocked = await store.setting<string[]>('blockedTargets', []);
  await store.pruneResolvedCandidates();
  const activeMarkers = await store.setting<Array<{ mutationId: string; conflictId: string; targets: string[] }>>('conflictBlocks', []);
  const conflictTargets = activeMarkers.flatMap(m => m.targets);
  const items: Array<{ tx: CrudTransaction; mutation: Mutation }> = [];
  const changed = new Set<string>();
  const current = () => { if (!isCurrent()) throw new CloudError('The workspace changed while syncing.', 409, 'workspace_changed'); };
  const recover = async (tx: CrudTransaction, mutation: Mutation | null, reason: string) => apply(async () => {
    current();
    const id = mutation?.id ?? crypto.randomUUID();
    const nextBlocked = [...new Set([...blocked, ...(mutation ? targets(mutation) : tx.crud.map(c => `${c.table}:${c.id}`))])];
    await store.db.writeTransaction(async db => {
      const ids = await store.setting<string[]>('recoveryIds', []);
      await store.setSetting(`recovery:${id}`, { mutation, crud: mutation ? undefined : tx.crud, reason, createdAt: new Date().toISOString() }, db);
      await store.setSetting('recoveryIds', [...new Set([...ids, id])], db);
      await store.setSetting('blockedTargets', nextBlocked, db);
    });
    current(); await tx.complete();
    blocked.splice(0, blocked.length, ...nextBlocked);
    if (mutation) { await store.deleteSetting(`mutation:${mutation.id}`); await store.deleteSetting(`wire:${mutation.id}`); }
  });
  for await (const tx of store.db.getCrudTransactions()) {
    current();
    let mutation: Mutation;
    try {
      const metadata = tx.crud.find(c => c.metadata)?.metadata;
      if (!metadata) throw new Error('Pending transaction has no recovery metadata.');
      mutation = await store.pendingMutation(metadata);
    } catch (error) {
      if (items.length) break;
      await recover(tx, null, (error as Error).message); return;
    }
    // Keep dependent commands out of a batch so a predecessor's durable outcome is known first.
    if (dependencies(mutation).some(key => changed.has(key))) break;
    const unresolved = await store.db.getAll<{ payload: string }>("SELECT payload FROM sync_conflicts WHERE status='open'");
    const cloudBlocked = unresolved.flatMap(r => {
      try { return targets(JSON.parse(r.payload).mutation); } catch { return []; }
    });
    if (dependencies(mutation).some(key => blocked.includes(key) || conflictTargets.includes(key) || cloudBlocked.includes(key))) {
      if (items.length) break;
      await recover(tx, mutation, 'Depends on work requiring recovery or conflict resolution. Recover this command explicitly after resolving its predecessor.'); return;
    }
    try { if (mutation.version === 2) validateV2(mutation); }
    catch (error) { if (items.length) break; await recover(tx, mutation, (error as Error).message); return; }
    const candidate = [...items.map(i => i.mutation), mutation];
    if (items.length && jsonBytes({ action: 'mutateBatch', mutations: candidate }) > protocolLimits.batchBytes) break;
    items.push({ tx, mutation }); targets(mutation).forEach(key => changed.add(key));
    if (items.length >= protocolLimits.batchCount || jsonBytes({ action: 'mutateBatch', mutations: candidate }) > protocolLimits.batchBytes) break;
  }
  if (!items.length) return;
  current();
  if (items.some(item => item.mutation.version === 2 && item.mutation.generation === 0)) throw new CloudError('Account metadata is not initialized yet.', 503, 'generation_not_initialized');
  // Persist the exact first submitted representation before network I/O.
  for (const item of items) await store.setSetting(`wire:${item.mutation.id}`, item.mutation);
  let results: BatchResult[];
  try {
    // Large legacy transactions retain their original identity and representation.
    if (items.length === 1) results = [{ id: items[0].mutation.id, outcome: await call<MutationOutcome>('mutate', { mutation: items[0].mutation }) }];
    else results = await call<BatchResult[]>('mutateBatch', { mutations: items.map(i => i.mutation) });
  } catch (error) {
    const failure = cloudFailure(error);
    if (failure.kind !== 'permanent') throw failure;
    // Batch-level failures do not prove that an individual command is invalid.
    if (items.length > 1) {
      results = [];
      for (const item of items) {
        current();
        try { results.push({ id: item.mutation.id, outcome: await call<MutationOutcome>('mutate', { mutation: item.mutation }) }); }
        catch (error) {
          const individual = cloudFailure(error);
          if (individual.kind !== 'permanent') throw individual;
          results.push({ id: item.mutation.id, error: { message: individual.message, status: individual.status, code: individual.code } });
        }
      }
    } else { await recover(items[0].tx, items[0].mutation, `${failure.code}: ${failure.message}`); return; }
  }
  for (const [index, item] of items.entries()) {
    current();
    const result = results[index];
    if (!result || result.id !== item.mutation.id) throw new CloudError('Invalid upload receipt sequence.', 502, 'invalid_receipt');
    if (result.error) {
      const failure = new CloudError(result.error.message, result.error.status, result.error.code);
      if (failure.kind !== 'permanent') throw failure;
      await recover(item.tx, item.mutation, `${failure.code}: ${failure.message}`); continue;
    }
    const outcome = result.outcome;
    if (!outcome || !['applied', 'conflict', 'rejected'].includes(outcome.status)) throw new CloudError('Missing upload receipt.', 502, 'invalid_receipt');
    await apply(async () => {
      current();
      await store.db.writeTransaction(async db => {
        await store.setSetting(`receipt:${item.mutation.id}`, outcome, db);
        if (outcome.status !== 'applied') {
          if (!outcome.conflictId) throw new CloudError('Unaccepted work has no durable recovery receipt.', 502, 'invalid_receipt');
          activeMarkers.push({ mutationId: item.mutation.id, conflictId: outcome.conflictId, targets: targets(item.mutation) });
          await store.setSetting('conflictBlocks', activeMarkers, db);
          // Preserve a local candidate even if downloads have not delivered its server conflict yet.
          await store.setSetting(`recovery:${item.mutation.id}`, { mutation: item.mutation, outcome }, db);
        }
      });
      current(); await item.tx.complete(outcome.checkpoint);
      await store.deleteSetting(`mutation:${item.mutation.id}`);
      await store.deleteSetting(`receipt:${item.mutation.id}`);
      await store.deleteSetting(`wire:${item.mutation.id}`);
      if (!(await store.db.getUploadQueueStats()).count) await store.setSetting('generation', outcome.generation);
    });
  }
  await apply(async () => { current(); await store.setSetting('lastUploadAt', new Date().toISOString()); });
}
