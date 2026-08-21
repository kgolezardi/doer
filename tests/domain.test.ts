import { describe, expect, it } from 'vitest';
import { loadDemoData } from './fixtures/demo-data';
import {
  completePlay,
  effectivePlayBucket,
  reorderPlayForDay,
  reorderPlays,
  sortNowPlaysByPursuit,
} from '../src/domain/play';
import { reorderPursuits, setPursuitArchived } from '../src/domain/pursuit';

const updatedAt = '2026-08-12T18:00:00.000Z';

describe('Play domain', () => {
  it('completes recurring and one-off Plays without mutating the input data', () => {
    const data = loadDemoData('2026-08-12');
    const original = structuredClone(data.plays);
    const recurring = data.plays.find((play) => play.text === 'Complete a gym session')!;
    const oneOff = data.plays.find((play) => play.recurrence !== 'daily' && play.bucket === 'now')!;

    const withRecurringComplete = completePlay(data.plays, recurring.id, data.today, updatedAt);
    const completedRecurring = withRecurringComplete.find((play) => play.id === recurring.id)!;
    expect(completedRecurring.bucket).toBe('now');
    expect(completedRecurring.completedOn).toBe(data.today);
    expect(effectivePlayBucket(completedRecurring, data.today)).toBe('played');
    expect(effectivePlayBucket(completedRecurring, '2026-08-13')).toBe('now');

    const withOneOffComplete = completePlay(withRecurringComplete, oneOff.id, data.today, updatedAt);
    expect(withOneOffComplete.find((play) => play.id === oneOff.id)).toMatchObject({
      bucket: 'played',
      completedOn: data.today,
    });
    expect(data.plays).toEqual(original);
  });

  it('clears daily completion when a recurring Play is dragged out of Played', () => {
    const data = loadDemoData('2026-08-12');
    const recurring = data.plays.find((play) => play.text === 'Complete a gym session')!;
    const completed = completePlay(data.plays, recurring.id, data.today, updatedAt);
    const moved = reorderPlayForDay(completed, recurring.id, data.today, 'later', 0, updatedAt);

    expect(moved.find((play) => play.id === recurring.id)).toMatchObject({
      bucket: 'later',
      sortOrder: 0,
      completedOn: null,
    });
  });

  it('reorders a Play and its siblings as a single collection operation', () => {
    const data = loadDemoData('2026-08-12');
    const pursuit = data.pursuits.find((item) => data.plays.filter((play) => play.pursuitId === item.id && play.bucket === 'now').length > 1)!;
    const now = data.plays
      .filter((play) => play.pursuitId === pursuit.id && play.bucket === 'now')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const reordered = reorderPlays(data.plays, now.at(-1)!.id, 'now', 0, updatedAt);
    const reorderedNow = reordered
      .filter((play) => play.pursuitId === pursuit.id && play.bucket === 'now')
      .sort((a, b) => a.sortOrder - b.sortOrder);

    expect(reorderedNow[0].id).toBe(now.at(-1)!.id);
    expect(reorderedNow.map((play) => play.sortOrder)).toEqual(reorderedNow.map((_, index) => index));
  });

  it('sorts the global Now list by pursuit and then by local play order', () => {
    const data = loadDemoData('2026-08-12');
    const sorted = sortNowPlaysByPursuit(data.plays, data.pursuits, updatedAt)
      .filter((play) => !play.deletedAt && play.bucket === 'now')
      .sort((a, b) => a.nowSortOrder! - b.nowSortOrder!);
    const pursuitRanks = new Map(
      data.pursuits
        .filter((pursuit) => !pursuit.deletedAt)
        .sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || a.sortOrder - b.sortOrder)
        .map((pursuit, index) => [pursuit.id, index]),
    );

    expect(sorted.map((play) => [pursuitRanks.get(play.pursuitId), play.sortOrder]))
      .toEqual([...sorted]
        .sort((a, b) => pursuitRanks.get(a.pursuitId)! - pursuitRanks.get(b.pursuitId)! || a.sortOrder - b.sortOrder)
        .map((play) => [pursuitRanks.get(play.pursuitId), play.sortOrder]));
    expect(sorted.map((play) => play.nowSortOrder)).toEqual(sorted.map((_, index) => index));
  });
});

describe('Pursuit domain', () => {
  it('keeps active and archived ordering coherent through pure transitions', () => {
    const data = loadDemoData('2026-08-12');
    const first = data.pursuits.find((pursuit) => !pursuit.archivedAt)!;
    const reordered = reorderPursuits(data.pursuits, first.id, 3, updatedAt);
    const archived = setPursuitArchived(reordered, first.id, true, updatedAt);

    expect(reordered).not.toBe(data.pursuits);
    expect(data.pursuits.find((pursuit) => pursuit.id === first.id)!.sortOrder).toBe(first.sortOrder);
    expect(archived.find((pursuit) => pursuit.id === first.id)!.archivedAt).toBe(updatedAt);
    expect(archived.filter((pursuit) => !pursuit.deletedAt && pursuit.archivedAt).map((pursuit) => pursuit.sortOrder))
      .toEqual(archived.filter((pursuit) => !pursuit.deletedAt && pursuit.archivedAt).map((_, index) => index));
  });
});
