// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { WorkspaceDatabase } from '../src/main/workspace-database';
import { uploadQueuedWork } from '../src/main/sync-upload';
import { CloudError } from '../src/shared/cloud-error';
import type { Mutation } from '../src/shared/sync';
const stores: WorkspaceDatabase[] = [], directories: string[] = [];
async function database() { const directory = await mkdtemp('/private/tmp/doer-upload-'); directories.push(directory); const store = await WorkspaceDatabase.open(path.join(directory, 'account.sqlite3'), crypto.randomUUID()); stores.push(store); await store.setSetting('generation', 1); return store; }
afterEach(async () => { for (const store of stores.splice(0)) await store.close(); for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
describe('durable upload outcomes', () => {
  it('saves permanent failures before ack, continues independent work, and preserves dependent commands', async () => {
    const store = await database();
    const parent = await store.execute({ type: 'createPursuit', name: 'Rejected parent' }, '2026-11-21') as { id: string };
    await store.execute({ type: 'createBlock', name: 'Independent', allocationSeconds: 60 }, '2026-11-21');
    await store.execute({ type: 'createPlay', pursuitId: parent.id, bucket: 'later', text: 'Dependent' }, '2026-11-21');
    const sent: string[] = [];
    await uploadQueuedWork({ store, isCurrent: () => true, call: async <T>(_action: string, body: object) => {
      const mutations = (body as { mutations: Mutation[] }).mutations;
      return mutations.map((m, i) => { sent.push(m.command.type); return { id: m.id, ...(i ? { outcome: { status: 'applied', generation: 1, revision: 1 } } : { error: { message: 'Invalid command', code: 'invalid_command', status: 422 } }) }; }) as T;
    } });
    expect(sent).toEqual(['createPursuit', 'createBlock']);
    expect(await store.setting<string[]>('recoveryIds', [])).toHaveLength(1);
    await uploadQueuedWork({ store, isCurrent: () => true, call: async () => { throw new Error('Dependent work must not upload'); } });
    expect(await store.setting<string[]>('recoveryIds', [])).toHaveLength(2);
    expect((await store.db.getUploadQueueStats()).count).toBe(0);
  });
  it.each([401, 429, 503, 409])('retains HTTP %s queued for retry or reauthentication', async status => {
    const store = await database(); await store.execute({ type: 'createPursuit', name: 'Keep queued' }, '2026-11-21');
    await expect(uploadQueuedWork({ store, isCurrent: () => true, call: async () => { throw new CloudError('Retry', status, status === 409 ? '40001' : 'gateway'); } })).rejects.toBeInstanceOf(CloudError);
    expect((await store.db.getUploadQueueStats()).count).toBe(1);
    expect(await store.setting('recoveryIds', [])).toEqual([]);
  });
  it('does not acknowledge a response arriving after workspace invalidation', async () => {
    const store = await database(); await store.execute({ type: 'createPursuit', name: 'Keep' }, '2026-11-21');
    let current = true;
    await expect(uploadQueuedWork({ store, isCurrent: () => current, call: async <T>() => { current = false; return { status: 'applied', generation: 1, revision: 1 } as T; } })).rejects.toMatchObject({ code: 'workspace_changed' });
    expect((await store.db.getUploadQueueStats()).count).toBe(1);
  });
  it('retains exact version-1 representations across upgrades and lost responses', async () => {
    const store = await database(); await store.execute({ type: 'createPursuit', name: 'Legacy' }, '2026-11-21');
    const tx = (await store.db.getNextCrudTransaction())!;
    const mutation = await store.pendingMutation(tx.crud[0].metadata!); delete mutation.version; delete mutation.scopes;
    await store.setSetting(`mutation:${mutation.id}`, mutation);
    const original = JSON.stringify(mutation);
    let seen = '';
    const call = async <T>(_action: string, body: object) => { seen = JSON.stringify((body as { mutation: Mutation }).mutation); throw new CloudError('Lost reply', 503); return {} as T; };
    await expect(uploadQueuedWork({ store, isCurrent: () => true, call })).rejects.toThrow('Lost reply');
    expect(seen).toBe(original);
    expect(JSON.stringify(await store.pendingMutation(tx.crud[0].metadata!))).toBe(original);
  });
  it('falls back to individual outcomes when a gateway rejects a batch', async () => {
    const store = await database();
    await store.execute({ type: 'createPursuit', name: 'One' }, '2026-11-21');
    await store.execute({ type: 'createBlock', name: 'Two', allocationSeconds: 60 }, '2026-11-21');
    const actions: string[] = [];
    await uploadQueuedWork({ store, isCurrent: () => true, call: async <T>(action: string) => {
      actions.push(action); if (action === 'mutateBatch') throw new CloudError('Gateway size limit', 413);
      return { status: 'applied', generation: 1, revision: 1 } as T;
    } });
    expect(actions).toEqual(['mutateBatch', 'mutate', 'mutate']);
    expect((await store.db.getUploadQueueStats()).count).toBe(0);
  });
  it('does not acknowledge a rejected transaction if durable recovery cannot be saved', async () => {
    const store = await database(); await store.execute({ type: 'createPursuit', name: 'Keep recoverable' }, '2026-11-21');
    const original = store.setSetting.bind(store);
    const write = vi.spyOn(store, 'setSetting').mockImplementation(async (key, value, tx) => { if (key.startsWith('recovery:')) throw new Error('Disk unavailable'); await original(key, value, tx); });
    try {
      await expect(uploadQueuedWork({ store, isCurrent: () => true, call: async () => { throw new CloudError('Invalid', 422); } })).rejects.toThrow('Disk unavailable');
      expect((await store.db.getUploadQueueStats()).count).toBe(1);
    } finally { write.mockRestore(); }
  });
  it('binds unknown generation once before the first attempt and freezes it for every retry', async () => {
    const store = await database(); await store.setSetting('generation', 0);
    await store.execute({ type: 'createPursuit', name: 'Immediate first-login edit' }, '2026-11-21');
    await store.setSetting('generation', 1);
    const generations: number[] = [];
    const call = async <T>(_action: string, body: object) => { generations.push((body as { mutation: Mutation }).mutation.generation); throw new CloudError('Lost response', 503); return {} as T; };
    await expect(uploadQueuedWork({ store, isCurrent: () => true, call })).rejects.toThrow('Lost response');
    await store.setSetting('generation', 2);
    await expect(uploadQueuedWork({ store, isCurrent: () => true, call })).rejects.toThrow('Lost response');
    expect(generations).toEqual([1, 1]);
  });

});
