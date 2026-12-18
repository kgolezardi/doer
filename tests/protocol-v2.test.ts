// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyDomainCommand } from '../src/domain/commands';
import { mergeMutation } from '../src/domain/sync-merge';
import { mutationScopes, scopedBaseline, validateV2 } from '../src/domain/sync-scope';
import { dataChanges, jsonBytes, type Mutation, type CloudSnapshot } from '../src/shared/sync';
import type { DomainCommand, DomainState } from '../src/shared/types';
import { createEmptyData } from './fixtures/empty-data';
import { CloudError, readCloudResponse } from '../src/shared/cloud-error';
import { createHandler } from '../supabase/functions/doer-api/source';

const userId = crypto.randomUUID(), pursuitId = crypto.randomUUID();
const context = { userId, id: pursuitId, now: '2026-11-21T12:00:00.000Z' };
const initial = applyDomainCommand(createEmptyData('2026-11-21'), { type: 'createPursuit', name: 'Learning' }, context).data;
export function v2(before: DomainState, command: DomainCommand): Mutation {
  const after = applyDomainCommand(before, command, { ...context, id: crypto.randomUUID(), now: '2026-11-21T13:00:00.000Z' }).data;
  const mutation: Mutation = { version: 2, id: crypto.randomUUID(), deviceId: crypto.randomUUID(), generation: 1, command, changes: dataChanges(before, after), base: {} };
  mutation.scopes = mutationScopes(before, mutation); mutation.base = scopedBaseline(before, mutation.scopes); return mutation;
}
const snapshot = (data: DomainState): CloudSnapshot => ({ data, generation: 1, revision: 1, timezone: 'UTC' });

describe('write protocol v2', () => {
  it('keeps Unicode text edits bounded with 2,000 unrelated historical moves', () => {
    const data = structuredClone(initial);
    const first = applyDomainCommand(data, { type: 'createMove', pursuitId, day: '2026-11-21', text: 'یادگیری 🌱 '.repeat(200) }, { ...context, id: crypto.randomUUID() }).data.moves[0];
    data.moves = Array.from({ length: 2000 }, (_, i) => ({ ...first, id: crypto.randomUUID(), sortOrder: i, text: `${i} ${first.text}` }));
    const mutation = v2(data, { type: 'updateMove', id: data.moves[0].id, text: 'A revised thought 🌿'.repeat(200) });
    validateV2(mutation);
    const small = v2({ ...data, moves: [data.moves[0]] }, mutation.command as DomainCommand);
    expect(jsonBytes(mutation)).toBe(jsonBytes(small));
    expect(Object.values(mutation.base).flat()).toHaveLength(2);
    expect(jsonBytes(mutation)).toBeLessThan(32_000);
    expect(mergeMutation(snapshot(data), mutation, userId).status).toBe('applied');
    console.info('protocol-v2 scale', JSON.stringify({ historicalMoves: data.moves.length, mutationBytes: jsonBytes(mutation), fullMovesBytes: jsonBytes(data.moves), baselineRows: 2 }));
  });
  it('allows unrelated play-list reorders and conflicts on the same list', () => {
    let data = structuredClone(initial);
    for (const bucket of ['later', 'played'] as const) for (let i = 0; i < 3; i++) data = applyDomainCommand(data, { type: 'createPlay', pursuitId, text: `${bucket} ${i}`, bucket }, { ...context, id: crypto.randomUUID() }).data;
    const local = v2(data, { type: 'reorderPlay', id: data.plays[2].id, bucket: 'later', targetIndex: 0 });
    const unrelated = applyDomainCommand(data, { type: 'reorderPlay', id: data.plays[5].id, bucket: 'played', targetIndex: 0 }, context).data;
    expect(mergeMutation(snapshot(unrelated), local, userId).status).toBe('applied');
    const same = applyDomainCommand(data, { type: 'reorderPlay', id: data.plays[1].id, bucket: 'later', targetIndex: 0 }, context).data;
    expect(mergeMutation(snapshot(same), local, userId).status).toBe('conflict');
  });
  it('preserves independent-field merging and rejects forged scopes and extra patches', () => {
    const local = v2(initial, { type: 'renamePursuit', id: pursuitId, name: 'New name' });
    const archived = applyDomainCommand(initial, { type: 'setPursuitArchived', id: pursuitId, archived: true }, context).data;
    expect(mergeMutation(snapshot(archived), local, userId).status).toBe('applied');
    local.scopes!.push({ table: 'moves', all: true });
    expect(() => validateV2(local)).toThrow('scope');
    const forged = v2(initial, { type: 'renamePursuit', id: pursuitId, name: 'New name' });
    forged.changes[0].after!.archived_at = context.now;
    expect(mergeMutation(snapshot(initial), forged, userId).status).toBe('rejected');
  });
  it('uses scoped server reads and returns retry receipts without any domain read', async () => {
    const mutation = v2(initial, { type: 'renamePursuit', id: pursuitId, name: 'Write' });
    const calls: string[] = []; let stored = false;
    const handler = createHandler({ url: 'https://local.test', key: 'public', writerKey: 'server', fetch: async (input) => {
      const name = String(input).split('/').at(-1)!; calls.push(name);
      if (name === 'user') return Response.json({ id: userId });
      if (name === 'doer_receipt') return Response.json(stored ? { status: 'applied', revision: 2, generation: 1 } : null);
      if (name === 'doer_read_scope') return Response.json({ rows: scopedBaseline(initial, mutation.scopes!), revision: 1, generation: 1, timezone: 'UTC' });
      if (name === 'doer_commit') { stored = true; return Response.json({ status: 'applied', revision: 2, generation: 1 }); }
      throw new Error(`Unexpected request ${name}`);
    } });
    const request = () => new Request('https://edge.test', { method: 'POST', headers: { authorization: 'Bearer test' }, body: JSON.stringify({ action: 'mutate', mutation }) });
    expect((await handler(request())).status).toBe(200);
    expect(calls).toEqual(['user', 'doer_receipt', 'doer_read_scope', 'doer_commit']);
    calls.length = 0;
    expect((await handler(request())).status).toBe(200);
    expect(calls).toEqual(['user', 'doer_receipt']);
  });
});

describe('typed cloud failures', () => {
  it.each([[401, 'auth'], [429, 'retry'], [502, 'retry'], [413, 'permanent'], [422, 'permanent']])('preserves non-JSON HTTP %s as %s', async (status, kind) => {
    const response = new Response('<html>gateway response</html>', { status: Number(status), headers: { 'Retry-After': '2' } });
    const error = await readCloudResponse(response).catch(e => e as CloudError);
    expect(error).toMatchObject({ status, kind, retryAfterMs: 2000 });
  });
  it('distinguishes revision races from permanent 409 failures and accepts null receipts', async () => {
    await expect(readCloudResponse(Response.json(null))).resolves.toBeNull();
    const error = await readCloudResponse(Response.json({ code: '40001', message: 'Retry scoped read' }, { status: 409 })).catch(e => e);
    expect((error as CloudError).kind).toBe('revision');
  });
});
