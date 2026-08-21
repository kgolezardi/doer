import { describe, expect, it } from 'vitest';
import { createSeedData } from '../src/data/seed';
import {
  selectActivePursuits,
  selectBlocks,
  selectCompletedPlaysForDay,
  selectMovesForPursuitDay,
  selectNowPlaysAcrossActivePursuits,
  selectPlaysForPursuitBucket,
  selectPursuits,
  selectPursuitsWithContentInDays,
  selectStatusForPursuitDay,
} from '../src/domain/selectors';

describe('snapshot selectors', () => {
  it('applies soft-deletion, archive visibility, and persisted ordering consistently', () => {
    const snapshot = createSeedData('2026-08-12');
    snapshot.pursuits[0] = { ...snapshot.pursuits[0], sortOrder: 2 };
    snapshot.pursuits[1] = { ...snapshot.pursuits[1], sortOrder: 0 };
    snapshot.pursuits[2] = { ...snapshot.pursuits[2], deletedAt: '2026-08-12T12:00:00.000Z' };
    snapshot.pursuits[3] = { ...snapshot.pursuits[3], archivedAt: '2026-08-12T12:00:00.000Z' };
    snapshot.blocks[0] = { ...snapshot.blocks[0], sortOrder: 4 };
    snapshot.blocks[1] = { ...snapshot.blocks[1], sortOrder: 0 };
    snapshot.blocks[2] = { ...snapshot.blocks[2], deletedAt: '2026-08-12T12:00:00.000Z' };

    expect(selectPursuits(snapshot).map((pursuit) => pursuit.id)).not.toContain(snapshot.pursuits[2].id);
    expect(selectActivePursuits(snapshot).map((pursuit) => pursuit.id)).toEqual(expect.arrayContaining([snapshot.pursuits[1].id, snapshot.pursuits[0].id]));
    expect(selectActivePursuits(snapshot)[0].id).toBe(snapshot.pursuits[1].id);
    expect(selectActivePursuits(snapshot).map((pursuit) => pursuit.id)).not.toContain(snapshot.pursuits[3].id);
    expect(selectBlocks(snapshot)[0].id).toBe(snapshot.blocks[1].id);
    expect(selectBlocks(snapshot).map((block) => block.id)).not.toContain(snapshot.blocks[2].id);
  });

  it('selects effective Plays, Moves, and status for a particular day', () => {
    const snapshot = createSeedData('2026-08-12');
    const pursuit = snapshot.pursuits[0];
    const recurring = snapshot.plays.find((play) => play.recurrence === 'daily')!;
    snapshot.plays = snapshot.plays.map((play) => play.id === recurring.id
      ? { ...play, pursuitId: pursuit.id, bucket: 'now', completedOn: snapshot.demoToday }
      : play);

    expect(selectPlaysForPursuitBucket(snapshot, pursuit.id, snapshot.demoToday, 'played').map((play) => play.id)).toContain(recurring.id);
    expect(selectPlaysForPursuitBucket(snapshot, pursuit.id, '2026-08-11', 'now').map((play) => play.id)).toContain(recurring.id);
    expect(selectMovesForPursuitDay(snapshot, pursuit.id, snapshot.demoToday).every((move) => move.pursuitId === pursuit.id && move.day === snapshot.demoToday)).toBe(true);
    expect(['nothing', 'thought', 'moved']).toContain(selectStatusForPursuitDay(snapshot, pursuit.id, snapshot.demoToday));
  });

  it('keeps cross-pursuit and review visibility rules out of components', () => {
    const snapshot = createSeedData('2026-08-12');
    const archived = snapshot.pursuits[0];
    snapshot.pursuits[0] = { ...archived, archivedAt: '2026-08-12T12:00:00.000Z' };
    const archivedPlay = snapshot.plays.find((play) => play.pursuitId === archived.id)!;
    snapshot.plays = snapshot.plays.map((play) => play.id === archivedPlay.id
      ? { ...play, bucket: 'now', completedOn: snapshot.demoToday }
      : play);

    expect(selectNowPlaysAcrossActivePursuits(snapshot, snapshot.demoToday).map((play) => play.id)).not.toContain(archivedPlay.id);
    expect(selectCompletedPlaysForDay(snapshot, snapshot.demoToday).map((play) => play.id)).toContain(archivedPlay.id);

    const periodDays = new Set([snapshot.demoToday]);
    const withContent = selectPursuitsWithContentInDays(snapshot, periodDays);
    const archivedHasContent = snapshot.moves.some((move) => !move.deletedAt && move.pursuitId === archived.id && periodDays.has(move.day))
      || snapshot.statuses.some((status) => !status.deletedAt && status.pursuitId === archived.id && periodDays.has(status.day));
    expect(withContent.some((pursuit) => pursuit.id === archived.id)).toBe(archivedHasContent);
  });
});
