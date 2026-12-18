import { describe, expect, it } from 'vitest';
import { mutationScopes, scopedBaseline } from '../src/domain/sync-scope';
import { applyDomainCommand } from '../src/domain/commands';
import { cloudCandidates, mergeMutation } from '../src/domain/sync-merge';
import { dataChanges, entityTables, rowsOf, stateKey, type CloudSnapshot, type Mutation } from '../src/shared/sync';
import type { DomainCommand, DomainState } from '../src/shared/types';
import { createEmptyData } from './fixtures/empty-data';

const userId = '11111111-1111-4111-8111-111111111111';
const deviceId = '22222222-2222-4222-8222-222222222222';
const pursuitId = '33333333-3333-4333-8333-333333333333';
const now = '2026-11-21T12:00:00.000Z';
const context = { userId, now, id: pursuitId };
const initial = applyDomainCommand(createEmptyData('2026-11-21'), { type: 'createPursuit', name: 'Learning' }, context).data;
const snap = (data = initial, generation = 1): CloudSnapshot => ({ data, generation, revision: 1, timezone: 'America/Toronto' });
function createMutation(before: DomainState, command: DomainCommand, version?: 2): Mutation {
  const after = applyDomainCommand(before, command, { ...context, now: '2026-11-21T13:00:00.000Z', id: crypto.randomUUID() }).data;
  const mutation: Mutation = { ...(version ? { version } : {}), id: crypto.randomUUID(), deviceId, generation: 1, command, changes: dataChanges(before, after), base: Object.fromEntries(entityTables.map(t => [t, rowsOf(before, t)])) };
  if (version) { mutation.scopes = mutationScopes(before, mutation); mutation.base = scopedBaseline(before, mutation.scopes); }
  return mutation;
}
describe.each([undefined, 2] as const)('cloud reconciliation, protocol %s', version => {
  const mutation = (before: DomainState, command: DomainCommand) => createMutation(before, command, version);
  it('accepts an offline command against its common baseline', () => {
    const result = mergeMutation(snap(), mutation(initial, { type: 'renamePursuit', id: pursuitId, name: 'Write' }), userId);
    expect(result.status).toBe('applied'); expect(result.changes[0].after?.name).toBe('Write');
  });
  it('keeps both versions when the same field changes', () => {
    const remote = applyDomainCommand(initial, { type: 'renamePursuit', id: pursuitId, name: 'Cloud name' }, context).data;
    const local = mutation(initial, { type: 'renamePursuit', id: pursuitId, name: 'Local name' });
    expect(mergeMutation(snap(remote), local, userId).status).toBe('conflict');
    expect(cloudCandidates(snap(remote), local)[0].after?.name).toBe('Cloud name');
  });
  it('automatically merges independent fields and accepts equal values', () => {
    const remote = applyDomainCommand(initial, { type: 'setPursuitArchived', id: pursuitId, archived: true }, context).data;
    const local = mutation(initial, { type: 'renamePursuit', id: pursuitId, name: 'New name' });
    const result = mergeMutation(snap(remote), local, userId);
    expect(result.status).toBe('applied'); expect(result.changes[0].after?.archived_at).toBe(now);
    const equal = applyDomainCommand(initial, { type: 'renamePursuit', id: pursuitId, name: 'New name' }, context).data;
    expect(mergeMutation(snap(equal), local, userId).status).toBe('applied');
  });
  it('never applies queued work from before an account restore', () => {
    const result = mergeMutation(snap(initial, 2), mutation(initial, { type: 'renamePursuit', id: pursuitId, name: 'Old offline work' }), userId);
    expect(result.status).toBe('conflict'); expect(result.changes).toEqual([]);
  });
  it('does not allow arbitrary patches that disagree with the declared command', () => {
    const local = mutation(initial, { type: 'renamePursuit', id: pursuitId, name: 'New' });
    local.changes[0].after!.archived_at = now;
    expect(mergeMutation(snap(), local, userId).status).toBe('rejected');
  });
  it('rejects ownership changes', () => {
    const local = mutation(initial, { type: 'renamePursuit', id: pursuitId, name: 'New' });
    local.changes[0].after!.user_id = deviceId;
    expect(mergeMutation(snap(), local, userId).status).toBe('rejected');
  });
  it('uses the same conflict policy when first linking an existing local dataset', () => {
    const local = mutation(initial, { type: 'renamePursuit', id: pursuitId, name: 'Offline name' });
    local.command = { type: version ? 'bootstrapRows' : 'mergeLocal' }; local.changes[0].before = null;
    expect(mergeMutation(snap(), local, userId).status).toBe('conflict');
    local.changes[0].after!.name = 'Learning';
    expect(mergeMutation(snap(), local, userId).status).toBe('applied');
  });
  it('does not combine deletion and concurrent editing', () => {
    const remote = applyDomainCommand(initial, { type: 'renamePursuit', id: pursuitId, name: 'Edited' }, context).data;
    expect(mergeMutation(snap(remote), mutation(initial, { type: 'deletePursuit', id: pursuitId }), userId).status).toBe('conflict');
  });
  it('checks reorder baselines as a collection instead of independently merging positions', () => {
    const two = applyDomainCommand(initial, { type: 'createPursuit', name: 'Second' }, { ...context, id: deviceId }).data;
    const local = mutation(two, { type: 'reorderPursuit', id: deviceId, targetIndex: 0 });
    const remote = applyDomainCommand(two, { type: 'createPursuit', name: 'Third' }, { ...context, id: crypto.randomUUID() }).data;
    expect(mergeMutation(snap(remote), local, userId).status).toBe('conflict');
  });
  it('matches daily statuses by pursuit and day even when offline clients generated different IDs', () => {
    const command = { type: 'setStatus', pursuitId, day: '2026-11-21', status: 'moved' } as const;
    const cloud = applyDomainCommand(initial, command, { ...context, id: crypto.randomUUID() }).data;
    const local = mutation(initial, command);
    expect(mergeMutation(snap(cloud), local, userId)).toMatchObject({ status: 'applied', changes: [] });
    const competing = mutation(initial, { ...command, status: 'thought' });
    expect(mergeMutation(snap(cloud), competing, userId).status).toBe('conflict');
  });
  it('merges text independently of recurring completion but keeps coupled play transitions coherent', () => {
    const playId = crypto.randomUUID();
    const created = applyDomainCommand(initial, { type: 'createPlay', pursuitId, text: 'Practice', bucket: 'now' }, { ...context, id: playId }).data;
    const recurring = applyDomainCommand(created, { type: 'setPlayRecurrence', id: playId, recurrence: 'daily' }, context).data;
    const completed = applyDomainCommand(recurring, { type: 'completePlay', id: playId, day: '2026-11-21' }, context).data;
    const text = mutation(recurring, { type: 'updatePlay', id: playId, text: 'Practice again' });
    const result = mergeMutation(snap(completed), text, userId);
    expect(result.status).toBe('applied');
    expect(result.changes.find(c => c.id === playId)?.after).toMatchObject({ text: 'Practice again', completed_on: '2026-11-21', recurrence: 'daily' });
    const moved = mutation(recurring, { type: 'movePlay', id: playId, bucket: 'later' });
    expect(mergeMutation(snap(completed), moved, userId).status).toBe('conflict');
  });
  it('is pure and does not mutate the original snapshot', () => {
    const data = structuredClone(initial); mergeMutation(snap(data), mutation(data, { type: 'renamePursuit', id: pursuitId, name: 'Changed' }), userId);
    expect(data).toEqual(initial); expect(stateKey('daily_statuses')).toBe('statuses');
  });
});
