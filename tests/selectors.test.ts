import { describe, expect, it } from 'vitest';
import { loadDemoData } from './fixtures/demo-data';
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

describe('data selectors', () => {
  it('applies soft-deletion, archive visibility, and persisted ordering consistently', () => {
    const data = loadDemoData('2026-08-12');
    data.pursuits[0] = { ...data.pursuits[0], sortOrder: 2 };
    data.pursuits[1] = { ...data.pursuits[1], sortOrder: 0 };
    data.pursuits[2] = { ...data.pursuits[2], deletedAt: '2026-08-12T12:00:00.000Z' };
    data.pursuits[3] = { ...data.pursuits[3], archivedAt: '2026-08-12T12:00:00.000Z' };
    data.blocks[0] = { ...data.blocks[0], sortOrder: 4 };
    data.blocks[1] = { ...data.blocks[1], sortOrder: 0 };
    data.blocks[2] = { ...data.blocks[2], deletedAt: '2026-08-12T12:00:00.000Z' };

    expect(selectPursuits(data).map((pursuit) => pursuit.id)).not.toContain(data.pursuits[2].id);
    expect(selectActivePursuits(data).map((pursuit) => pursuit.id)).toEqual(expect.arrayContaining([data.pursuits[1].id, data.pursuits[0].id]));
    expect(selectActivePursuits(data)[0].id).toBe(data.pursuits[1].id);
    expect(selectActivePursuits(data).map((pursuit) => pursuit.id)).not.toContain(data.pursuits[3].id);
    expect(selectBlocks(data)[0].id).toBe(data.blocks[1].id);
    expect(selectBlocks(data).map((block) => block.id)).not.toContain(data.blocks[2].id);
  });

  it('selects effective Plays, Moves, and status for a particular day', () => {
    const data = loadDemoData('2026-08-12');
    const pursuit = data.pursuits[0];
    const recurring = data.plays.find((play) => play.recurrence === 'daily')!;
    data.plays = data.plays.map((play) => play.id === recurring.id
      ? { ...play, pursuitId: pursuit.id, bucket: 'now', completedOn: data.today }
      : play);

    expect(selectPlaysForPursuitBucket(data, pursuit.id, data.today, 'played').map((play) => play.id)).toContain(recurring.id);
    expect(selectPlaysForPursuitBucket(data, pursuit.id, '2026-08-11', 'now').map((play) => play.id)).toContain(recurring.id);
    expect(selectMovesForPursuitDay(data, pursuit.id, data.today).every((move) => move.pursuitId === pursuit.id && move.day === data.today)).toBe(true);
    expect(['nothing', 'thought', 'moved']).toContain(selectStatusForPursuitDay(data, pursuit.id, data.today));
  });

  it('keeps cross-pursuit and review visibility rules out of components', () => {
    const data = loadDemoData('2026-08-12');
    const archived = data.pursuits[0];
    data.pursuits[0] = { ...archived, archivedAt: '2026-08-12T12:00:00.000Z' };
    const archivedPlay = data.plays.find((play) => play.pursuitId === archived.id)!;
    data.plays = data.plays.map((play) => play.id === archivedPlay.id
      ? { ...play, bucket: 'now', completedOn: data.today }
      : play);

    expect(selectNowPlaysAcrossActivePursuits(data, data.today).map((play) => play.id)).not.toContain(archivedPlay.id);
    expect(selectCompletedPlaysForDay(data, data.today).map((play) => play.id)).toContain(archivedPlay.id);

    const periodDays = new Set([data.today]);
    const withContent = selectPursuitsWithContentInDays(data, periodDays);
    const archivedHasContent = data.moves.some((move) => !move.deletedAt && move.pursuitId === archived.id && periodDays.has(move.day))
      || data.statuses.some((status) => !status.deletedAt && status.pursuitId === archived.id && periodDays.has(status.day));
    expect(withContent.some((pursuit) => pursuit.id === archived.id)).toBe(archivedHasContent);
  });
});
