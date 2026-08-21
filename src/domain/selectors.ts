import type {
  Block,
  DailyStatus,
  DoerSnapshot,
  LocalDate,
  Move,
  Play,
  PlayBucket,
  Pursuit,
  StatusValue,
} from '../shared/types';
import { compareNowPlayOrder, comparePlayOrder, comparePursuitOrder } from './order';
import { effectivePlayBucket } from './play';

export function selectPursuits(snapshot: DoerSnapshot): Pursuit[] {
  return snapshot.pursuits
    .filter((pursuit) => !pursuit.deletedAt)
    .sort(comparePursuitOrder);
}

export function selectActivePursuits(snapshot: DoerSnapshot): Pursuit[] {
  return selectPursuits(snapshot).filter((pursuit) => !pursuit.archivedAt);
}

export function selectPursuitsByArchiveState(snapshot: DoerSnapshot, archived: boolean): Pursuit[] {
  return selectPursuits(snapshot).filter((pursuit) => Boolean(pursuit.archivedAt) === archived);
}

export function selectPursuitsById(snapshot: DoerSnapshot, activeOnly = false): Map<string, Pursuit> {
  const pursuits = activeOnly ? selectActivePursuits(snapshot) : selectPursuits(snapshot);
  return new Map(pursuits.map((pursuit) => [pursuit.id, pursuit]));
}

export function selectBlocks(snapshot: DoerSnapshot): Block[] {
  return snapshot.blocks
    .filter((block) => !block.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function selectStatusForPursuitDay(
  snapshot: DoerSnapshot,
  pursuitId: string,
  day: LocalDate,
): StatusValue {
  return snapshot.statuses.find((status) => (
    !status.deletedAt && status.pursuitId === pursuitId && status.day === day
  ))?.status ?? 'nothing';
}

export function selectStatusesForPursuitDays(
  snapshot: DoerSnapshot,
  pursuitId: string,
  days: ReadonlySet<LocalDate>,
): DailyStatus[] {
  return snapshot.statuses.filter((status) => (
    !status.deletedAt && status.pursuitId === pursuitId && days.has(status.day)
  ));
}

export function selectMovesForPursuitDay(
  snapshot: DoerSnapshot,
  pursuitId: string,
  day: LocalDate,
): Move[] {
  return snapshot.moves
    .filter((move) => !move.deletedAt && move.pursuitId === pursuitId && move.day === day)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function selectMovesForPursuitDays(
  snapshot: DoerSnapshot,
  pursuitId: string,
  days: ReadonlySet<LocalDate>,
): Move[] {
  return snapshot.moves
    .filter((move) => !move.deletedAt && move.pursuitId === pursuitId && days.has(move.day))
    .sort((a, b) => a.day.localeCompare(b.day) || a.sortOrder - b.sortOrder);
}

export function selectPlaysForPursuitBucket(
  snapshot: DoerSnapshot,
  pursuitId: string,
  day: LocalDate,
  bucket: PlayBucket,
): Play[] {
  return snapshot.plays
    .filter((play) => (
      !play.deletedAt
      && play.pursuitId === pursuitId
      && effectivePlayBucket(play, day) === bucket
    ))
    .sort(comparePlayOrder);
}

export function selectOpenPlayCountForPursuit(
  snapshot: DoerSnapshot,
  pursuitId: string,
  day: LocalDate,
): number {
  return snapshot.plays.filter((play) => (
    !play.deletedAt
    && play.pursuitId === pursuitId
    && effectivePlayBucket(play, day) !== 'played'
  )).length;
}

export function selectNowPlaysAcrossActivePursuits(snapshot: DoerSnapshot, day: LocalDate): Play[] {
  const activePursuitIds = new Set(selectActivePursuits(snapshot).map((pursuit) => pursuit.id));
  return snapshot.plays
    .filter((play) => (
      !play.deletedAt
      && activePursuitIds.has(play.pursuitId)
      && effectivePlayBucket(play, day) === 'now'
    ))
    .sort(compareNowPlayOrder);
}

export function selectCompletedPlaysForDay(snapshot: DoerSnapshot, day: LocalDate): Play[] {
  const pursuitIds = new Set(selectPursuits(snapshot).map((pursuit) => pursuit.id));
  return snapshot.plays.filter((play) => (
    !play.deletedAt && pursuitIds.has(play.pursuitId) && play.completedOn === day
  ));
}

export function selectPursuitsWithContentInDays(
  snapshot: DoerSnapshot,
  days: ReadonlySet<LocalDate>,
): Pursuit[] {
  const pursuitIdsWithContent = new Set<string>();
  snapshot.statuses.forEach((status) => {
    if (!status.deletedAt && days.has(status.day)) pursuitIdsWithContent.add(status.pursuitId);
  });
  snapshot.moves.forEach((move) => {
    if (!move.deletedAt && days.has(move.day)) pursuitIdsWithContent.add(move.pursuitId);
  });
  return selectPursuits(snapshot).filter((pursuit) => (
    !pursuit.archivedAt || pursuitIdsWithContent.has(pursuit.id)
  ));
}
