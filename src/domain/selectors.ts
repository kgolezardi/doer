import type {
  Block,
  DailyStatus,
  DomainState,
  LocalDate,
  Move,
  Play,
  PlayBucket,
  Pursuit,
  StatusValue,
} from '../shared/types';
import { compareNowPlayOrder, comparePlayOrder, comparePursuitOrder } from './order';
import { effectivePlayBucket } from './play';

export function selectPursuits(data: DomainState): Pursuit[] {
  return data.pursuits
    .filter((pursuit) => !pursuit.deletedAt)
    .sort(comparePursuitOrder);
}

export function selectActivePursuits(data: DomainState): Pursuit[] {
  return selectPursuits(data).filter((pursuit) => !pursuit.archivedAt);
}

export function selectPursuitsByArchiveState(data: DomainState, archived: boolean): Pursuit[] {
  return selectPursuits(data).filter((pursuit) => Boolean(pursuit.archivedAt) === archived);
}

export function selectPursuitsById(data: DomainState, activeOnly = false): Map<string, Pursuit> {
  const pursuits = activeOnly ? selectActivePursuits(data) : selectPursuits(data);
  return new Map(pursuits.map((pursuit) => [pursuit.id, pursuit]));
}

export function selectBlocks(data: DomainState): Block[] {
  return data.blocks
    .filter((block) => !block.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function selectStatusForPursuitDay(
  data: DomainState,
  pursuitId: string,
  day: LocalDate,
): StatusValue {
  return data.statuses.find((status) => (
    !status.deletedAt && status.pursuitId === pursuitId && status.day === day
  ))?.status ?? 'nothing';
}

export function selectStatusesForPursuitDays(
  data: DomainState,
  pursuitId: string,
  days: ReadonlySet<LocalDate>,
): DailyStatus[] {
  return data.statuses.filter((status) => (
    !status.deletedAt && status.pursuitId === pursuitId && days.has(status.day)
  ));
}

export function selectMovesForPursuitDay(
  data: DomainState,
  pursuitId: string,
  day: LocalDate,
): Move[] {
  return data.moves
    .filter((move) => !move.deletedAt && move.pursuitId === pursuitId && move.day === day)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function selectMovesForPursuitDays(
  data: DomainState,
  pursuitId: string,
  days: ReadonlySet<LocalDate>,
): Move[] {
  return data.moves
    .filter((move) => !move.deletedAt && move.pursuitId === pursuitId && days.has(move.day))
    .sort((a, b) => a.day.localeCompare(b.day) || a.sortOrder - b.sortOrder);
}

export function selectPlaysForPursuitBucket(
  data: DomainState,
  pursuitId: string,
  day: LocalDate,
  bucket: PlayBucket,
): Play[] {
  return data.plays
    .filter((play) => (
      !play.deletedAt
      && play.pursuitId === pursuitId
      && effectivePlayBucket(play, day) === bucket
    ))
    .sort(comparePlayOrder);
}

export function selectOpenPlayCountForPursuit(
  data: DomainState,
  pursuitId: string,
  day: LocalDate,
): number {
  return data.plays.filter((play) => (
    !play.deletedAt
    && play.pursuitId === pursuitId
    && effectivePlayBucket(play, day) !== 'played'
  )).length;
}

export function selectNowPlaysAcrossActivePursuits(data: DomainState, day: LocalDate): Play[] {
  const activePursuitIds = new Set(selectActivePursuits(data).map((pursuit) => pursuit.id));
  return data.plays
    .filter((play) => (
      !play.deletedAt
      && activePursuitIds.has(play.pursuitId)
      && effectivePlayBucket(play, day) === 'now'
    ))
    .sort(compareNowPlayOrder);
}

export function selectCompletedPlaysForDay(data: DomainState, day: LocalDate): Play[] {
  const pursuitIds = new Set(selectPursuits(data).map((pursuit) => pursuit.id));
  return data.plays.filter((play) => (
    !play.deletedAt && pursuitIds.has(play.pursuitId) && play.completedOn === day
  ));
}

export function selectPursuitsWithContentInDays(
  data: DomainState,
  days: ReadonlySet<LocalDate>,
): Pursuit[] {
  const pursuitIdsWithContent = new Set<string>();
  data.statuses.forEach((status) => {
    if (!status.deletedAt && days.has(status.day)) pursuitIdsWithContent.add(status.pursuitId);
  });
  data.moves.forEach((move) => {
    if (!move.deletedAt && days.has(move.day)) pursuitIdsWithContent.add(move.pursuitId);
  });
  return selectPursuits(data).filter((pursuit) => (
    !pursuit.archivedAt || pursuitIdsWithContent.has(pursuit.id)
  ));
}
