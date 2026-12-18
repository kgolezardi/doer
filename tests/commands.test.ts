// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { applyDomainCommand } from '../src/domain/commands';
import { LOCAL_USER_ID } from '../src/shared/constants';
import type { DomainCommand, DomainCommandResult, DomainState } from '../src/shared/types';
import { loadDemoData } from './fixtures/demo-data';
import { effectivePlayBucket } from '../src/domain/play';

describe('domain commands', () => {
  let data: DomainState;
  beforeEach(() => { data = loadDemoData('2026-08-12'); });
  function execute<C extends DomainCommand>(command: C): DomainCommandResult<C> {
    const next = applyDomainCommand(data, command, { userId: LOCAL_USER_ID, id: crypto.randomUUID(), now: '2026-08-12T12:00:00.000Z' });
    data = next.data;
    return next.result as DomainCommandResult<C>;
  }

  it('preserves pursuit identity when renaming and archives without losing history', () => {
    const pursuit = data.pursuits[0];
    const originalId = pursuit.id;
    const moveCount = data.moves.filter((move) => move.pursuitId === originalId).length;
    execute({ type: 'renamePursuit', id: originalId, name: 'Meet thoughtful people' });
    execute({ type: 'setPursuitArchived', id: originalId, archived: true });
    const updated = data.pursuits.find((item) => item.id === originalId);
    expect(updated?.name).toBe('Meet thoughtful people');
    expect(updated?.archivedAt).toBeTruthy();
    expect(data.moves.filter((move) => move.pursuitId === originalId)).toHaveLength(moveCount);
  });

  it('reorders pursuits within active and archived lists', () => {
    const original = data.pursuits;
    const firstId = original[0].id;
    const lastId = original.at(-1)!.id;

    execute({ type: 'reorderPursuit', id: lastId, targetIndex: 0 });
    const active = data.pursuits
      .filter((item) => !item.deletedAt && !item.archivedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(active[0].id).toBe(lastId);
    expect(active.map((item) => item.sortOrder)).toEqual(active.map((_, index) => index));

    execute({ type: 'setPursuitArchived', id: firstId, archived: true });
    const archived = data.pursuits.filter((item) => !item.deletedAt && item.archivedAt);
    expect(archived).toHaveLength(1);
    expect(archived[0].sortOrder).toBe(0);
    expect(data.pursuits.find((item) => item.id === lastId)?.sortOrder).toBe(0);
  });

  it('soft deletes entities', () => {
    const play = data.plays[0];
    execute({ type: 'deletePlay', id: play.id });
    expect(data.plays.find((item) => item.id === play.id)?.deletedAt).toBeTruthy();
  });

  it('rejects missing parents without changing input state', () => {
    const before = structuredClone(data);
    expect(() => execute({
      type: 'createPlay', pursuitId: '00000000-0000-4000-8000-999999999999', text: 'Orphaned play', bucket: 'now',
    })).toThrow('Pursuit does not exist');

    expect(data).toEqual(before);
  });

  it('validates untrusted commands before applying them', () => {
    const before = structuredClone(data);

    expect(() => applyDomainCommand(data, {
      type: 'renamePursuit', id: 'not-a-uuid', name: 'Rejected',
    }, { userId: LOCAL_USER_ID, id: crypto.randomUUID(), now: '2026-08-12T12:00:00.000Z' })).toThrow('id must be a UUID');
    expect(() => applyDomainCommand(data, { type: 'unknownCommand' }, { userId: LOCAL_USER_ID, id: crypto.randomUUID(), now: '2026-08-12T12:00:00.000Z' })).toThrow('Unsupported domain command');

    expect(data).toEqual(before);
  });

  it('moves plays without creating moves', () => {
    const play = data.plays.find((item) => item.bucket === 'now')!;
    const moveCount = data.moves.length;
    execute({ type: 'movePlay', id: play.id, bucket: 'played' });
    expect(data.plays.find((item) => item.id === play.id)?.bucket).toBe('played');
    expect(data.moves).toHaveLength(moveCount);
  });

  it('records recurring completion by day without changing the underlying bucket', () => {
    const gymPlay = data.plays.find((play) => play.text === 'Complete a gym session')!;
    expect(gymPlay.recurrence).toBe('daily');

    execute({ type: 'completePlay', id: gymPlay.id, day: '2026-08-12' });
    execute({ type: 'completePlay', id: gymPlay.id, day: '2026-08-12' });
    expect(data.plays.find((play) => play.id === gymPlay.id)?.bucket).toBe('now');
    const completed = data.plays.find((play) => play.id === gymPlay.id)!;
    expect(completed.completedOn).toBe('2026-08-12');
    expect(effectivePlayBucket(completed, '2026-08-12')).toBe('played');
    expect(effectivePlayBucket(completed, '2026-08-13')).toBe('now');
  });

  it('lets a completed recurring play be dragged back to Now or Later', () => {
    const gymPlay = data.plays.find((play) => play.text === 'Complete a gym session')!;
    execute({ type: 'completePlay', id: gymPlay.id, day: '2026-08-12' });
    expect(effectivePlayBucket(data.plays.find((play) => play.id === gymPlay.id)!, '2026-08-12')).toBe('played');

    execute({ type: 'reorderPlayForDay', id: gymPlay.id, day: '2026-08-12', bucket: 'later', targetIndex: 0 });
    const updatedPlay = data.plays.find((play) => play.id === gymPlay.id)!;
    expect(updatedPlay.bucket).toBe('later');
    expect(effectivePlayBucket(updatedPlay, '2026-08-12')).toBe('later');
    expect(updatedPlay.completedOn).toBeNull();
  });

  it('clears completedOn when a completed one-off play leaves Played', () => {
    const play = data.plays.find((item) => item.bucket === 'now' && !item.recurrence)!;
    execute({ type: 'completePlay', id: play.id, day: '2026-08-12' });
    expect(data.plays.find((item) => item.id === play.id)).toMatchObject({ bucket: 'played', completedOn: '2026-08-12' });

    execute({ type: 'reorderPlayForDay', id: play.id, day: '2026-08-12', bucket: 'later', targetIndex: 0 });
    expect(data.plays.find((item) => item.id === play.id)).toMatchObject({ bucket: 'later', completedOn: null });
  });

  it('treats dragging into Played as completion for recurring and non-recurring plays', () => {
    const recurring = data.plays.find((play) => play.text === 'Complete a gym session')!;
    const oneOff = data.plays.find((play) => play.bucket === 'now' && !play.recurrence)!;

    execute({ type: 'reorderPlayForDay', id: recurring.id, day: '2026-08-12', bucket: 'played', targetIndex: 0 });
    execute({ type: 'reorderPlayForDay', id: oneOff.id, day: '2026-08-12', bucket: 'played', targetIndex: 0 });
    const completedRecurring = data.plays.find((play) => play.id === recurring.id)!;
    const completedOneOff = data.plays.find((play) => play.id === oneOff.id)!;
    expect(completedRecurring.bucket).toBe('now');
    expect(completedRecurring.completedOn).toBe('2026-08-12');
    expect(completedOneOff.bucket).toBe('played');
    expect(completedOneOff.completedOn).toBe('2026-08-12');
  });

  it('keeps non-recurring completion permanent and can toggle recurrence independently', () => {
    const play = data.plays.find((item) => item.bucket === 'now' && !item.recurrence)!;
    execute({ type: 'setPlayRecurrence', id: play.id, recurrence: 'daily' });
    expect(data.plays.find((item) => item.id === play.id)?.recurrence).toBe('daily');
    execute({ type: 'setPlayRecurrence', id: play.id, recurrence: null });
    execute({ type: 'completePlay', id: play.id, day: '2026-08-12' });
    const completed = data.plays.find((item) => item.id === play.id)!;
    expect(completed.bucket).toBe('played');
    expect(completed.completedOn).toBe('2026-08-12');
  });

  it('reorders plays within a bucket and inserts at a position across buckets', () => {
    const pursuitId = data.pursuits[0].id;
    const first = execute({ type: 'createPlay', pursuitId, text: 'First new play', bucket: 'now' });
    const second = execute({ type: 'createPlay', pursuitId, text: 'Second new play', bucket: 'now' });

    execute({ type: 'reorderPlay', id: second.id, bucket: 'now', targetIndex: 0 });
    const reorderedNow = data.plays
      .filter((item) => !item.deletedAt && item.pursuitId === pursuitId && item.bucket === 'now')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(reorderedNow[0].id).toBe(second.id);
    expect(reorderedNow.map((item) => item.sortOrder)).toEqual([0, 1, 2]);

    execute({ type: 'reorderPlay', id: first.id, bucket: 'later', targetIndex: 0 });
    const reorderedLater = data.plays
      .filter((item) => !item.deletedAt && item.pursuitId === pursuitId && item.bucket === 'later')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(reorderedLater[0].id).toBe(first.id);
    expect(reorderedLater.map((item) => item.sortOrder)).toEqual([0, 1]);
  });

  it('maintains an independent persistent order for the cross-pursuit Now list', () => {
    const originalNow = data.plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    const moved = originalNow.at(-1)!;
    const localSortOrder = moved.sortOrder;

    execute({ type: 'reorderNowPlay', id: moved.id, targetIndex: 0 });
    const reordered = data.plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    expect(reordered[0].id).toBe(moved.id);
    expect(reordered.map((item) => item.nowSortOrder)).toEqual(reordered.map((_, index) => index));
    expect(reordered[0].sortOrder).toBe(localSortOrder);

    execute({ type: 'movePlay', id: moved.id, bucket: 'later' });
    expect(data.plays.find((item) => item.id === moved.id)?.nowSortOrder).toBeNull();
    const remaining = data.plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    expect(remaining.map((item) => item.nowSortOrder)).toEqual(remaining.map((_, index) => index));
  });

  it('sorts the persistent Now list by pursuit and local play order', () => {
    execute({ type: 'sortNowPlaysByPursuit' });
    const pursuitRanks = new Map(
      data.pursuits
        .filter((pursuit) => !pursuit.deletedAt)
        .sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || a.sortOrder - b.sortOrder)
        .map((pursuit, index) => [pursuit.id, index]),
    );
    const sorted = data.plays
      .filter((play) => !play.deletedAt && play.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);

    expect(sorted.map((play) => [pursuitRanks.get(play.pursuitId), play.sortOrder]))
      .toEqual([...sorted]
        .sort((a, b) => pursuitRanks.get(a.pursuitId)! - pursuitRanks.get(b.pursuitId)! || a.sortOrder - b.sortOrder)
        .map((play) => [pursuitRanks.get(play.pursuitId), play.sortOrder]));
  });

  it('keeps status independent from move entry', () => {
    const pursuit = data.pursuits[2];
    execute({ type: 'setStatus', pursuitId: pursuit.id, day: '2026-08-12', status: 'nothing' });
    execute({ type: 'createMove', pursuitId: pursuit.id, day: '2026-08-12', text: 'Updated résumé' });
    expect(data.statuses.find((item) => !item.deletedAt && item.pursuitId === pursuit.id && item.day === '2026-08-12')).toBeUndefined();
  });
});
