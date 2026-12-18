// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { WorkspaceDatabase } from '../src/main/workspace-database';
import { mergeMutation } from '../src/domain/sync-merge';
import { decodeRow, type CloudSnapshot, type Mutation } from '../src/shared/sync';
const open: WorkspaceDatabase[] = [];
const directories: string[] = [];
afterEach(async () => { for (const db of open.splice(0)) await db.close(); for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
async function database(user: string | null = null) {
  const directory = await mkdtemp('/private/tmp/doer-phase4-'); directories.push(directory);
  const db = await WorkspaceDatabase.open(path.join(directory, 'workspace.sqlite3'), user); open.push(db); return db;
}
describe('PowerSync workspaces', () => {
  it('stores local-only writes without a growing upload queue and survives reopening', async () => {
    const db = await database();
    await db.execute({ type: 'createPursuit', name: 'Offline' }, '2026-11-21');
    expect((await db.load('2026-11-21')).pursuits[0].name).toBe('Offline');
    expect((await db.db.getUploadQueueStats()).count).toBe(0);
    await db.close(); open.splice(open.indexOf(db), 1);
    const reopened = await WorkspaceDatabase.open(db.filename, null); open.push(reopened);
    expect((await reopened.load('2026-11-21')).pursuits[0].name).toBe('Offline');
  });
  it('queues atomic recoverable commands with stable metadata and the authenticated owner', async () => {
    const user = crypto.randomUUID(), db = await database(user); await db.setSetting('generation', 1);
    await db.execute({ type: 'createPursuit', name: 'Synced' }, '2026-11-21');
    const transaction = await db.db.getNextCrudTransaction();
    expect(transaction?.crud.length).toBe(1);
    const mutation: Mutation = await db.pendingMutation(transaction!.crud[0].metadata!);
    expect(mutation.changes[0].after?.user_id).toBe(user);
    const empty = { today: '2026-11-21', earliestRecordedDay: '2026-11-21', revision: 0, pursuits: [], plays: [], moves: [], statuses: [], blocks: [] };
    expect(mergeMutation({ data: empty, revision: 0, generation: 1, timezone: 'UTC' }, mutation, user).status).toBe('applied');
    expect((await db.db.getNextCrudTransaction())!.crud[0].metadata).toBe(transaction!.crud[0].metadata);
  });
  it('queues only changed rows and rejects invalid commands without leaving pending work', async () => {
    const db = await database(crypto.randomUUID()), today = '2026-11-21';
    await db.execute({ type: 'createPursuit', name: 'Original' }, today);
    const pursuit = (await db.load(today)).pursuits[0];
    await db.execute({ type: 'createPlay', pursuitId: pursuit.id, text: 'Unrelated play', bucket: 'now' }, today);
    for (let tx = await db.db.getNextCrudTransaction(); tx; tx = await db.db.getNextCrudTransaction()) await tx.complete();
    const before = await db.load(today);
    await db.execute({ type: 'renamePursuit', id: pursuit.id, name: 'Targeted update' }, today);
    const tx = (await db.db.getNextCrudTransaction())!;
    expect(tx.crud.map(row => ({ table: row.table, op: row.op }))).toEqual([{ table: 'pursuits', op: 'PATCH' }]);
    expect((await db.load(today)).plays).toEqual(before.plays);
    await tx.complete();
    await expect(db.execute({ type: 'createPlay', pursuitId: crypto.randomUUID(), text: 'Orphan', bucket: 'now' }, today)).rejects.toThrow('Pursuit does not exist');
    expect((await db.load(today)).plays).toEqual(before.plays);
    expect((await db.db.getUploadQueueStats()).count).toBe(0);
  });
  it('uploads unrelated first-sign-in records when a matching UUID requires resolution', async () => {
    const user = crypto.randomUUID(), db = await database(user); await db.setSetting('generation', 1);
    await db.execute({ type: 'createPursuit', name: 'Cloud name' }, '2026-11-21');
    const existing = await db.load('2026-11-21');
    await (await db.db.getNextCrudTransaction())!.complete();
    const incoming = structuredClone(existing);
    incoming.pursuits[0].name = 'Different local name';
    incoming.pursuits.push({ ...incoming.pursuits[0], id: crypto.randomUUID(), name: 'Unrelated local pursuit', sortOrder: 1 });
    await db.merge(incoming, '2026-11-21');
    const snapshot: CloudSnapshot = { data: existing, revision: 0, generation: 1, timezone: 'UTC' };
    const outcomes: string[] = [];
    for (let tx = await db.db.getNextCrudTransaction(); tx; tx = await db.db.getNextCrudTransaction()) {
      const mutation = await db.pendingMutation(tx.crud[0].metadata!);
      const result = mergeMutation(snapshot, mutation, user); outcomes.push(result.status);
      for (const change of result.changes) if (change.table === 'pursuits') snapshot.data.pursuits = [...snapshot.data.pursuits.filter(p => p.id !== change.id), decodeRow(change.after!) as typeof existing.pursuits[number]];
      await tx.complete();
    }
    expect(outcomes).toEqual(['conflict', 'applied']);
    expect(snapshot.data.pursuits.map(p => p.name)).toEqual(['Cloud name', 'Unrelated local pursuit']);
  });
});
