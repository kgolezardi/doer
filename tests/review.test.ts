import { describe, expect, it } from 'vitest';
import { aggregatePeriod, normalizeMoveText } from '../src/domain/review';
import { loadDemoData } from './fixtures/demo-data';

describe('review aggregation', () => {
  it('normalizes whitespace and case', () => {
    expect(normalizeMoveText('  READ   10 Pages  ')).toBe('read 10 pages');
  });

  it('deduplicates moves and applies moved-first status precedence', () => {
    const data = loadDemoData('2026-08-12');
    const reading = data.pursuits[3];
    const rollup = aggregatePeriod(data, '2026-07-14', '2026-08-12').find((item) => item.pursuitId === reading.id)!;
    expect(rollup.status).toBe('moved');
    expect(rollup.moves.find((move) => normalizeMoveText(move.text) === 'read 10 pages')?.count).toBeGreaterThan(1);
  });

  it('hides archived pursuits with no content in a period', () => {
    const data = loadDemoData('2026-08-12');
    data.pursuits[2] = { ...data.pursuits[2], archivedAt: '2026-08-01T00:00:00Z' };
    const result = aggregatePeriod(data, '2026-08-11', '2026-08-12');
    expect(result.some((item) => item.pursuitId === data.pursuits[2].id)).toBe(false);
  });

  it('returns aggregated pursuits in their persisted Plan order', () => {
    const data = loadDemoData('2026-08-12');
    data.pursuits[0] = { ...data.pursuits[0], sortOrder: 1 };
    data.pursuits[1] = { ...data.pursuits[1], sortOrder: 0 };
    const result = aggregatePeriod(data, '2026-08-11', '2026-08-12');
    expect(result[0].pursuitId).toBe(data.pursuits[1].id);
    expect(result[1].pursuitId).toBe(data.pursuits[0].id);
  });
});
