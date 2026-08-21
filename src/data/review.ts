import { daysBetween } from '../shared/date';
import type { DoerSnapshot, LocalDate, StatusValue } from '../shared/types';
import {
  selectMovesForPursuitDays,
  selectPursuits,
  selectStatusesForPursuitDays,
} from '../domain/selectors';

export interface AggregatedMove {
  text: string;
  count: number;
}

export interface PursuitRollup {
  pursuitId: string;
  status: StatusValue;
  moves: AggregatedMove[];
}

export function normalizeMoveText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export function aggregatePeriod(snapshot: DoerSnapshot, start: LocalDate, end: LocalDate): PursuitRollup[] {
  const days = new Set(daysBetween(start, end));
  const pursuits = selectPursuits(snapshot);
  const pursuitsById = new Map(pursuits.map((pursuit) => [pursuit.id, pursuit]));
  return pursuits
    .map((pursuit) => {
      const statuses = selectStatusesForPursuitDays(snapshot, pursuit.id, days);
      const status: StatusValue = statuses.some((item) => item.status === 'moved')
        ? 'moved'
        : statuses.some((item) => item.status === 'thought') ? 'thought' : 'nothing';

      const grouped = new Map<string, AggregatedMove>();
      selectMovesForPursuitDays(snapshot, pursuit.id, days).forEach((move) => {
        const key = normalizeMoveText(move.text);
        const existing = grouped.get(key);
        if (existing) existing.count += 1;
        else grouped.set(key, { text: move.text.trim().replace(/\s+/g, ' '), count: 1 });
      });

      return { pursuitId: pursuit.id, status, moves: [...grouped.values()] };
    })
    .filter((rollup) => {
      const pursuit = pursuitsById.get(rollup.pursuitId);
      return !pursuit?.archivedAt || rollup.status !== 'nothing' || rollup.moves.length > 0;
    });
}
