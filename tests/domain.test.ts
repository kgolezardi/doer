import { describe, expect, it } from 'vitest';
import { createSeedData } from '../src/data/seed';
import {
  completePlay,
  effectivePlayBucket,
  reorderPlayForDay,
  reorderPlays,
} from '../src/domain/play';
import { reorderPursuits, setPursuitArchived } from '../src/domain/pursuit';

const updatedAt = '2026-08-12T18:00:00.000Z';

describe('Play domain', () => {
  it('completes recurring and one-off Plays without mutating the input snapshot', () => {
    const snapshot = createSeedData('2026-08-12');
    const original = structuredClone(snapshot.plays);
    const recurring = snapshot.plays.find((play) => play.text === 'Complete a gym session')!;
    const oneOff = snapshot.plays.find((play) => play.recurrence !== 'daily' && play.bucket === 'now')!;

    const withRecurringComplete = completePlay(snapshot.plays, recurring.id, snapshot.demoToday, updatedAt);
    const completedRecurring = withRecurringComplete.find((play) => play.id === recurring.id)!;
    expect(completedRecurring.bucket).toBe('now');
    expect(completedRecurring.completedOn).toBe(snapshot.demoToday);
    expect(effectivePlayBucket(completedRecurring, snapshot.demoToday)).toBe('played');
    expect(effectivePlayBucket(completedRecurring, '2026-08-13')).toBe('now');

    const withOneOffComplete = completePlay(withRecurringComplete, oneOff.id, snapshot.demoToday, updatedAt);
    expect(withOneOffComplete.find((play) => play.id === oneOff.id)).toMatchObject({
      bucket: 'played',
      completedOn: snapshot.demoToday,
    });
    expect(snapshot.plays).toEqual(original);
  });

  it('clears daily completion when a recurring Play is dragged out of Played', () => {
    const snapshot = createSeedData('2026-08-12');
    const recurring = snapshot.plays.find((play) => play.text === 'Complete a gym session')!;
    const completed = completePlay(snapshot.plays, recurring.id, snapshot.demoToday, updatedAt);
    const moved = reorderPlayForDay(completed, recurring.id, snapshot.demoToday, 'later', 0, updatedAt);

    expect(moved.find((play) => play.id === recurring.id)).toMatchObject({
      bucket: 'later',
      sortOrder: 0,
      completedOn: null,
    });
  });

  it('reorders a Play and its siblings as a single collection operation', () => {
    const snapshot = createSeedData('2026-08-12');
    const pursuit = snapshot.pursuits.find((item) => snapshot.plays.filter((play) => play.pursuitId === item.id && play.bucket === 'now').length > 1)!;
    const now = snapshot.plays
      .filter((play) => play.pursuitId === pursuit.id && play.bucket === 'now')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const reordered = reorderPlays(snapshot.plays, now.at(-1)!.id, 'now', 0, updatedAt);
    const reorderedNow = reordered
      .filter((play) => play.pursuitId === pursuit.id && play.bucket === 'now')
      .sort((a, b) => a.sortOrder - b.sortOrder);

    expect(reorderedNow[0].id).toBe(now.at(-1)!.id);
    expect(reorderedNow.map((play) => play.sortOrder)).toEqual(reorderedNow.map((_, index) => index));
  });
});

describe('Pursuit domain', () => {
  it('keeps active and archived ordering coherent through pure transitions', () => {
    const snapshot = createSeedData('2026-08-12');
    const first = snapshot.pursuits.find((pursuit) => !pursuit.archivedAt)!;
    const reordered = reorderPursuits(snapshot.pursuits, first.id, 3, updatedAt);
    const archived = setPursuitArchived(reordered, first.id, true, updatedAt);

    expect(reordered).not.toBe(snapshot.pursuits);
    expect(snapshot.pursuits.find((pursuit) => pursuit.id === first.id)!.sortOrder).toBe(first.sortOrder);
    expect(archived.find((pursuit) => pursuit.id === first.id)!.archivedAt).toBe(updatedAt);
    expect(archived.filter((pursuit) => !pursuit.deletedAt && pursuit.archivedAt).map((pursuit) => pursuit.sortOrder))
      .toEqual(archived.filter((pursuit) => !pursuit.deletedAt && pursuit.archivedAt).map((_, index) => index));
  });
});
