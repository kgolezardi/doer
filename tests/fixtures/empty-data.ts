import type { DomainState, LocalDate } from '../../src/shared/types';

export function createEmptyData(today: LocalDate): DomainState {
  return {
    revision: 0, today, earliestRecordedDay: today,
    pursuits: [], plays: [], moves: [], statuses: [], blocks: [],
  };
}
