// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteDomainService } from '../src/main/domain-service';
import { SqliteDatabase } from '../src/main/sqlite-database';
import { loadDemoData } from './fixtures/demo-data';
import { effectivePlayBucket } from '../src/domain/play';

describe('SQLite domain service', () => {
  let store: SqliteDatabase;
  let service: SqliteDomainService;

  beforeEach(() => {
    store = new SqliteDatabase(':memory:');
    store.replaceFromBackup(
      loadDemoData('2026-08-12'),
      { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: true },
      { day: '2026-08-12', active: null, accumulatedMsByBlock: {}, displayMode: 'remaining', revision: 0 },
    );
    service = new SqliteDomainService(store, '2026-08-12');
  });

  afterEach(() => store.close());

  it('preserves pursuit identity when renaming and archives without losing history', async () => {
    const pursuit = service.getData().pursuits[0];
    const originalId = pursuit.id;
    const moveCount = service.getData().moves.filter((move) => move.pursuitId === originalId).length;
    await service.execute({ type: 'renamePursuit', id: originalId, name: 'Meet thoughtful people' });
    await service.execute({ type: 'setPursuitArchived', id: originalId, archived: true });
    const updated = service.getData().pursuits.find((item) => item.id === originalId);
    expect(updated?.name).toBe('Meet thoughtful people');
    expect(updated?.archivedAt).toBeTruthy();
    expect(service.getData().moves.filter((move) => move.pursuitId === originalId)).toHaveLength(moveCount);
  });

  it('uses targeted SQL without replacing unrelated tables', async () => {
    const before = service.getData();
    store.connection.exec(`
      CREATE TRIGGER reject_play_delete BEFORE DELETE ON plays
      BEGIN SELECT RAISE(ABORT, 'plays must not be replaced'); END;
    `);

    await service.execute({ type: 'renamePursuit', id: before.pursuits[0].id, name: 'Targeted update' });
    const after = service.getData();
    expect(after.pursuits[0].name).toBe('Targeted update');
    expect(after.plays).toEqual(before.plays);
    expect(after.revision).toBe(before.revision + 1);
  });

  it('reorders pursuits within active and archived lists', async () => {
    const original = service.getData().pursuits;
    const firstId = original[0].id;
    const lastId = original.at(-1)!.id;

    await service.execute({ type: 'reorderPursuit', id: lastId, targetIndex: 0 });
    const active = service.getData().pursuits
      .filter((item) => !item.deletedAt && !item.archivedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(active[0].id).toBe(lastId);
    expect(active.map((item) => item.sortOrder)).toEqual(active.map((_, index) => index));

    await service.execute({ type: 'setPursuitArchived', id: firstId, archived: true });
    const archived = service.getData().pursuits.filter((item) => !item.deletedAt && item.archivedAt);
    expect(archived).toHaveLength(1);
    expect(archived[0].sortOrder).toBe(0);
    expect(service.getData().pursuits.find((item) => item.id === lastId)?.sortOrder).toBe(0);
  });

  it('soft deletes entities and notifies subscribers', async () => {
    const listener = vi.fn();
    service.subscribe(listener);
    const play = service.getData().plays[0];
    await service.execute({ type: 'deletePlay', id: play.id });
    expect(service.getData().plays.find((item) => item.id === play.id)?.deletedAt).toBeTruthy();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('rolls back a foreign-key failure without changing persisted or cached state', async () => {
    const before = structuredClone(service.getData());
    await expect(service.execute({
      type: 'createPlay', pursuitId: '00000000-0000-4000-8000-999999999999', text: 'Orphaned play', bucket: 'now',
    })).rejects.toThrow(/FOREIGN KEY constraint failed/);

    expect(service.getData()).toEqual(before);
    expect(service.getData()).toEqual(before);
  });

  it('validates untrusted commands at the same boundary that dispatches them', async () => {
    const before = structuredClone(service.getData());
    const listener = vi.fn();
    service.subscribe(listener);

    await expect(service.executeFromIpc({
      type: 'renamePursuit', id: 'not-a-uuid', name: 'Rejected',
    })).rejects.toThrow('id must be a UUID');
    await expect(service.executeFromIpc({ type: 'unknownCommand' })).rejects.toThrow('Unsupported domain command');

    expect(service.getData()).toEqual(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('moves plays without creating moves', async () => {
    const play = service.getData().plays.find((item) => item.bucket === 'now')!;
    const moveCount = service.getData().moves.length;
    await service.execute({ type: 'movePlay', id: play.id, bucket: 'played' });
    expect(service.getData().plays.find((item) => item.id === play.id)?.bucket).toBe('played');
    expect(service.getData().moves).toHaveLength(moveCount);
  });

  it('records recurring completion by day without changing the underlying bucket', async () => {
    const gymPlay = service.getData().plays.find((play) => play.text === 'Complete a gym session')!;
    expect(gymPlay.recurrence).toBe('daily');

    await service.execute({ type: 'completePlay', id: gymPlay.id, day: '2026-08-12' });
    await service.execute({ type: 'completePlay', id: gymPlay.id, day: '2026-08-12' });
    const data = service.getData();
    expect(data.plays.find((play) => play.id === gymPlay.id)?.bucket).toBe('now');
    const completed = data.plays.find((play) => play.id === gymPlay.id)!;
    expect(completed.completedOn).toBe('2026-08-12');
    expect(effectivePlayBucket(completed, '2026-08-12')).toBe('played');
    expect(effectivePlayBucket(completed, '2026-08-13')).toBe('now');
  });

  it('lets a completed recurring play be dragged back to Now or Later', async () => {
    const gymPlay = service.getData().plays.find((play) => play.text === 'Complete a gym session')!;
    await service.execute({ type: 'completePlay', id: gymPlay.id, day: '2026-08-12' });
    expect(effectivePlayBucket(service.getData().plays.find((play) => play.id === gymPlay.id)!, '2026-08-12')).toBe('played');

    await service.execute({ type: 'reorderPlayForDay', id: gymPlay.id, day: '2026-08-12', bucket: 'later', targetIndex: 0 });
    const data = service.getData();
    const updatedPlay = data.plays.find((play) => play.id === gymPlay.id)!;
    expect(updatedPlay.bucket).toBe('later');
    expect(effectivePlayBucket(updatedPlay, '2026-08-12')).toBe('later');
    expect(updatedPlay.completedOn).toBeNull();
  });

  it('clears completedOn when a completed one-off play leaves Played', async () => {
    const play = service.getData().plays.find((item) => item.bucket === 'now' && !item.recurrence)!;
    await service.execute({ type: 'completePlay', id: play.id, day: '2026-08-12' });
    expect(service.getData().plays.find((item) => item.id === play.id)).toMatchObject({ bucket: 'played', completedOn: '2026-08-12' });

    await service.execute({ type: 'reorderPlayForDay', id: play.id, day: '2026-08-12', bucket: 'later', targetIndex: 0 });
    expect(service.getData().plays.find((item) => item.id === play.id)).toMatchObject({ bucket: 'later', completedOn: null });
  });

  it('treats dragging into Played as completion for recurring and non-recurring plays', async () => {
    const recurring = service.getData().plays.find((play) => play.text === 'Complete a gym session')!;
    const oneOff = service.getData().plays.find((play) => play.bucket === 'now' && !play.recurrence)!;

    await service.execute({ type: 'reorderPlayForDay', id: recurring.id, day: '2026-08-12', bucket: 'played', targetIndex: 0 });
    await service.execute({ type: 'reorderPlayForDay', id: oneOff.id, day: '2026-08-12', bucket: 'played', targetIndex: 0 });
    const data = service.getData();
    const completedRecurring = data.plays.find((play) => play.id === recurring.id)!;
    const completedOneOff = data.plays.find((play) => play.id === oneOff.id)!;
    expect(completedRecurring.bucket).toBe('now');
    expect(completedRecurring.completedOn).toBe('2026-08-12');
    expect(completedOneOff.bucket).toBe('played');
    expect(completedOneOff.completedOn).toBe('2026-08-12');
  });

  it('keeps non-recurring completion permanent and can toggle recurrence independently', async () => {
    const play = service.getData().plays.find((item) => item.bucket === 'now' && !item.recurrence)!;
    await service.execute({ type: 'setPlayRecurrence', id: play.id, recurrence: 'daily' });
    expect(service.getData().plays.find((item) => item.id === play.id)?.recurrence).toBe('daily');
    await service.execute({ type: 'setPlayRecurrence', id: play.id, recurrence: null });
    await service.execute({ type: 'completePlay', id: play.id, day: '2026-08-12' });
    const completed = service.getData().plays.find((item) => item.id === play.id)!;
    expect(completed.bucket).toBe('played');
    expect(completed.completedOn).toBe('2026-08-12');
  });

  it('reorders plays within a bucket and inserts at a position across buckets', async () => {
    const pursuitId = service.getData().pursuits[0].id;
    const first = await service.execute({ type: 'createPlay', pursuitId, text: 'First new play', bucket: 'now' });
    const second = await service.execute({ type: 'createPlay', pursuitId, text: 'Second new play', bucket: 'now' });

    await service.execute({ type: 'reorderPlay', id: second.id, bucket: 'now', targetIndex: 0 });
    const reorderedNow = service.getData().plays
      .filter((item) => !item.deletedAt && item.pursuitId === pursuitId && item.bucket === 'now')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(reorderedNow[0].id).toBe(second.id);
    expect(reorderedNow.map((item) => item.sortOrder)).toEqual([0, 1, 2]);

    await service.execute({ type: 'reorderPlay', id: first.id, bucket: 'later', targetIndex: 0 });
    const reorderedLater = service.getData().plays
      .filter((item) => !item.deletedAt && item.pursuitId === pursuitId && item.bucket === 'later')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(reorderedLater[0].id).toBe(first.id);
    expect(reorderedLater.map((item) => item.sortOrder)).toEqual([0, 1]);
  });

  it('maintains an independent persistent order for the cross-pursuit Now list', async () => {
    const originalNow = service.getData().plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    const moved = originalNow.at(-1)!;
    const localSortOrder = moved.sortOrder;

    await service.execute({ type: 'reorderNowPlay', id: moved.id, targetIndex: 0 });
    const reordered = service.getData().plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    expect(reordered[0].id).toBe(moved.id);
    expect(reordered.map((item) => item.nowSortOrder)).toEqual(reordered.map((_, index) => index));
    expect(reordered[0].sortOrder).toBe(localSortOrder);

    await service.execute({ type: 'movePlay', id: moved.id, bucket: 'later' });
    expect(service.getData().plays.find((item) => item.id === moved.id)?.nowSortOrder).toBeNull();
    const remaining = service.getData().plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    expect(remaining.map((item) => item.nowSortOrder)).toEqual(remaining.map((_, index) => index));
  });

  it('sorts the persistent Now list by pursuit and local play order', async () => {
    await service.execute({ type: 'sortNowPlaysByPursuit' });
    const data = service.getData();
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

  it('keeps status independent from move entry', async () => {
    const pursuit = service.getData().pursuits[2];
    await service.execute({ type: 'setStatus', pursuitId: pursuit.id, day: '2026-08-12', status: 'nothing' });
    await service.execute({ type: 'createMove', pursuitId: pursuit.id, day: '2026-08-12', text: 'Updated résumé' });
    expect(service.getData().statuses.find((item) => !item.deletedAt && item.pursuitId === pursuit.id && item.day === '2026-08-12')).toBeUndefined();
  });
});
