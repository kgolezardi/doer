import { describe, expect, it, vi } from 'vitest';
import { InMemoryDoerRepository } from '../src/data/repository';
import { createSeedData } from '../src/data/seed';
import { effectivePlayBucket } from '../src/domain/play';

describe('InMemoryDoerRepository', () => {
  it('preserves pursuit identity when renaming and archives without losing history', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const pursuit = repository.getSnapshot().pursuits[0];
    const originalId = pursuit.id;
    const moveCount = repository.getSnapshot().moves.filter((move) => move.pursuitId === originalId).length;
    await repository.renamePursuit(originalId, 'Meet thoughtful people');
    await repository.setPursuitArchived(originalId, true);
    const updated = repository.getSnapshot().pursuits.find((item) => item.id === originalId);
    expect(updated?.name).toBe('Meet thoughtful people');
    expect(updated?.archivedAt).toBeTruthy();
    expect(repository.getSnapshot().moves.filter((move) => move.pursuitId === originalId)).toHaveLength(moveCount);
  });

  it('reorders pursuits within active and archived lists', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const original = repository.getSnapshot().pursuits;
    const firstId = original[0].id;
    const lastId = original.at(-1)!.id;

    await repository.reorderPursuit(lastId, 0);
    const active = repository.getSnapshot().pursuits
      .filter((item) => !item.deletedAt && !item.archivedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(active[0].id).toBe(lastId);
    expect(active.map((item) => item.sortOrder)).toEqual(active.map((_, index) => index));

    await repository.setPursuitArchived(firstId, true);
    const archived = repository.getSnapshot().pursuits.filter((item) => !item.deletedAt && item.archivedAt);
    expect(archived).toHaveLength(1);
    expect(archived[0].sortOrder).toBe(0);
    expect(repository.getSnapshot().pursuits.find((item) => item.id === lastId)?.sortOrder).toBe(0);
  });

  it('soft deletes entities and notifies subscribers', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const listener = vi.fn();
    repository.subscribe(listener);
    const play = repository.getSnapshot().plays[0];
    await repository.deletePlay(play.id);
    expect(repository.getSnapshot().plays.find((item) => item.id === play.id)?.deletedAt).toBeTruthy();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('moves plays without creating moves', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const play = repository.getSnapshot().plays.find((item) => item.bucket === 'now')!;
    const moveCount = repository.getSnapshot().moves.length;
    await repository.movePlay(play.id, 'played');
    expect(repository.getSnapshot().plays.find((item) => item.id === play.id)?.bucket).toBe('played');
    expect(repository.getSnapshot().moves).toHaveLength(moveCount);
  });

  it('records recurring completion by day without changing the underlying bucket', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const gymPlay = repository.getSnapshot().plays.find((play) => play.text === 'Complete a gym session')!;
    expect(gymPlay.recurrence).toBe('daily');

    await repository.completePlay(gymPlay.id, '2026-08-12');
    await repository.completePlay(gymPlay.id, '2026-08-12');
    const snapshot = repository.getSnapshot();
    expect(snapshot.plays.find((play) => play.id === gymPlay.id)?.bucket).toBe('now');
    const completed = snapshot.plays.find((play) => play.id === gymPlay.id)!;
    expect(completed.completedOn).toBe('2026-08-12');
    expect(effectivePlayBucket(completed, '2026-08-12')).toBe('played');
    expect(effectivePlayBucket(completed, '2026-08-13')).toBe('now');
  });

  it('lets a completed recurring play be dragged back to Now or Later', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const gymPlay = repository.getSnapshot().plays.find((play) => play.text === 'Complete a gym session')!;
    await repository.completePlay(gymPlay.id, '2026-08-12');
    expect(effectivePlayBucket(repository.getSnapshot().plays.find((play) => play.id === gymPlay.id)!, '2026-08-12')).toBe('played');

    await repository.reorderPlayForDay(gymPlay.id, '2026-08-12', 'later', 0);
    const snapshot = repository.getSnapshot();
    const updatedPlay = snapshot.plays.find((play) => play.id === gymPlay.id)!;
    expect(updatedPlay.bucket).toBe('later');
    expect(effectivePlayBucket(updatedPlay, '2026-08-12')).toBe('later');
    expect(updatedPlay.completedOn).toBeNull();
  });

  it('clears completedOn when a completed one-off play leaves Played', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const play = repository.getSnapshot().plays.find((item) => item.bucket === 'now' && !item.recurrence)!;
    await repository.completePlay(play.id, '2026-08-12');
    expect(repository.getSnapshot().plays.find((item) => item.id === play.id)).toMatchObject({ bucket: 'played', completedOn: '2026-08-12' });

    await repository.reorderPlayForDay(play.id, '2026-08-12', 'later', 0);
    expect(repository.getSnapshot().plays.find((item) => item.id === play.id)).toMatchObject({ bucket: 'later', completedOn: null });
  });

  it('treats dragging into Played as completion for recurring and non-recurring plays', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const recurring = repository.getSnapshot().plays.find((play) => play.text === 'Complete a gym session')!;
    const oneOff = repository.getSnapshot().plays.find((play) => play.bucket === 'now' && !play.recurrence)!;

    await repository.reorderPlayForDay(recurring.id, '2026-08-12', 'played', 0);
    await repository.reorderPlayForDay(oneOff.id, '2026-08-12', 'played', 0);
    const snapshot = repository.getSnapshot();
    const completedRecurring = snapshot.plays.find((play) => play.id === recurring.id)!;
    const completedOneOff = snapshot.plays.find((play) => play.id === oneOff.id)!;
    expect(completedRecurring.bucket).toBe('now');
    expect(completedRecurring.completedOn).toBe('2026-08-12');
    expect(completedOneOff.bucket).toBe('played');
    expect(completedOneOff.completedOn).toBe('2026-08-12');
  });

  it('keeps non-recurring completion permanent and can toggle recurrence independently', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const play = repository.getSnapshot().plays.find((item) => item.bucket === 'now' && !item.recurrence)!;
    await repository.setPlayRecurrence(play.id, 'daily');
    expect(repository.getSnapshot().plays.find((item) => item.id === play.id)?.recurrence).toBe('daily');
    await repository.setPlayRecurrence(play.id, null);
    await repository.completePlay(play.id, '2026-08-12');
    const completed = repository.getSnapshot().plays.find((item) => item.id === play.id)!;
    expect(completed.bucket).toBe('played');
    expect(completed.completedOn).toBe('2026-08-12');
  });

  it('reorders plays within a bucket and inserts at a position across buckets', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const pursuitId = repository.getSnapshot().pursuits[0].id;
    const first = await repository.createPlay(pursuitId, 'First new play', 'now');
    const second = await repository.createPlay(pursuitId, 'Second new play', 'now');

    await repository.reorderPlay(second.id, 'now', 0);
    const reorderedNow = repository.getSnapshot().plays
      .filter((item) => !item.deletedAt && item.pursuitId === pursuitId && item.bucket === 'now')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(reorderedNow[0].id).toBe(second.id);
    expect(reorderedNow.map((item) => item.sortOrder)).toEqual([0, 1, 2]);

    await repository.reorderPlay(first.id, 'later', 0);
    const reorderedLater = repository.getSnapshot().plays
      .filter((item) => !item.deletedAt && item.pursuitId === pursuitId && item.bucket === 'later')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(reorderedLater[0].id).toBe(first.id);
    expect(reorderedLater.map((item) => item.sortOrder)).toEqual([0, 1]);
  });

  it('maintains an independent persistent order for the cross-pursuit Now list', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const originalNow = repository.getSnapshot().plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    const moved = originalNow.at(-1)!;
    const localSortOrder = moved.sortOrder;

    await repository.reorderNowPlay(moved.id, 0);
    const reordered = repository.getSnapshot().plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    expect(reordered[0].id).toBe(moved.id);
    expect(reordered.map((item) => item.nowSortOrder)).toEqual(reordered.map((_, index) => index));
    expect(reordered[0].sortOrder).toBe(localSortOrder);

    await repository.movePlay(moved.id, 'later');
    expect(repository.getSnapshot().plays.find((item) => item.id === moved.id)?.nowSortOrder).toBeNull();
    const remaining = repository.getSnapshot().plays
      .filter((item) => !item.deletedAt && item.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    expect(remaining.map((item) => item.nowSortOrder)).toEqual(remaining.map((_, index) => index));
  });

  it('keeps status independent from move entry', async () => {
    const repository = new InMemoryDoerRepository(createSeedData('2026-08-12'));
    const pursuit = repository.getSnapshot().pursuits[2];
    await repository.setStatus(pursuit.id, '2026-08-12', 'nothing');
    await repository.createMove(pursuit.id, '2026-08-12', 'Updated résumé');
    expect(repository.getSnapshot().statuses.find((item) => !item.deletedAt && item.pursuitId === pursuit.id && item.day === '2026-08-12')).toBeUndefined();
  });
});
