import { describe, expect, it } from 'vitest';
import { aggregatePeriod, normalizeMoveText } from '../src/data/review';
import { createSeedData } from '../src/data/seed';

describe('review aggregation', () => {
  it('normalizes whitespace and case', () => {
    expect(normalizeMoveText('  READ   10 Pages  ')).toBe('read 10 pages');
  });

  it('deduplicates moves and applies moved-first status precedence', () => {
    const snapshot = createSeedData('2026-08-12');
    const reading = snapshot.pursuits[3];
    const rollup = aggregatePeriod(snapshot, '2026-07-14', '2026-08-12').find((item) => item.pursuitId === reading.id)!;
    expect(rollup.status).toBe('moved');
    expect(rollup.moves.find((move) => normalizeMoveText(move.text) === 'read 10 pages')?.count).toBeGreaterThan(1);
  });

  it('hides archived pursuits with no content in a period', () => {
    const snapshot = createSeedData('2026-08-12');
    snapshot.pursuits[2] = { ...snapshot.pursuits[2], archivedAt: '2026-08-01T00:00:00Z' };
    const result = aggregatePeriod(snapshot, '2026-08-11', '2026-08-12');
    expect(result.some((item) => item.pursuitId === snapshot.pursuits[2].id)).toBe(false);
  });

  it('returns aggregated pursuits in their persisted Plan order', () => {
    const snapshot = createSeedData('2026-08-12');
    snapshot.pursuits[0] = { ...snapshot.pursuits[0], sortOrder: 1 };
    snapshot.pursuits[1] = { ...snapshot.pursuits[1], sortOrder: 0 };
    const result = aggregatePeriod(snapshot, '2026-08-11', '2026-08-12');
    expect(result[0].pursuitId).toBe(snapshot.pursuits[1].id);
    expect(result[1].pursuitId).toBe(snapshot.pursuits[0].id);
  });
});
