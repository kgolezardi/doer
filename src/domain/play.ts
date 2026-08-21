import type { LocalDate, Play, PlayBucket, PlayRecurrence, Pursuit } from '../shared/types';
import { compareNowPlayOrder, comparePlayOrder, comparePursuitOrder } from './order';

export function effectivePlayBucket(play: Play, day: LocalDate): PlayBucket {
  if (play.recurrence === 'daily' && play.bucket !== 'played' && play.completedOn === day) return 'played';
  return play.bucket;
}

export function reorderPlays(
  plays: Play[],
  playId: string,
  bucket: PlayBucket,
  targetIndex: number,
  updatedAt: string,
): Play[] {
  const play = plays.find((item) => item.id === playId && !item.deletedAt);
  if (!play) return plays;

  const sourceItems = plays
    .filter((item) => !item.deletedAt && item.id !== playId && item.pursuitId === play.pursuitId && item.bucket === play.bucket)
    .sort(comparePlayOrder);
  const targetItems = play.bucket === bucket ? sourceItems : plays
    .filter((item) => !item.deletedAt && item.id !== playId && item.pursuitId === play.pursuitId && item.bucket === bucket)
    .sort(comparePlayOrder);
  const insertAt = Math.min(targetItems.length, Math.max(0, Math.round(targetIndex)));
  const reorderedTarget = [...targetItems];
  reorderedTarget.splice(insertAt, 0, play);

  const updates = new Map<string, { bucket: PlayBucket; sortOrder: number }>();
  if (play.bucket !== bucket) sourceItems.forEach((item, index) => updates.set(item.id, { bucket: play.bucket, sortOrder: index }));
  reorderedTarget.forEach((item, index) => updates.set(item.id, { bucket, sortOrder: index }));

  const nowOrders = new Map<string, number | null>();
  if ((play.bucket === 'now') !== (bucket === 'now')) {
    const nowPlays = plays
      .filter((item) => !item.deletedAt && item.id !== playId && item.bucket === 'now')
      .sort(compareNowPlayOrder);
    if (bucket === 'now') nowPlays.push(play);
    nowPlays.forEach((item, index) => nowOrders.set(item.id, index));
    nowOrders.set(playId, bucket === 'now' ? nowPlays.length - 1 : null);
  }

  return plays.map((item) => {
    const update = updates.get(item.id);
    const hasNowUpdate = nowOrders.has(item.id);
    return update || hasNowUpdate ? {
      ...item,
      ...update,
      ...(hasNowUpdate ? { nowSortOrder: nowOrders.get(item.id)! } : {}),
      updatedAt,
    } : item;
  });
}

export function reorderPlayForDay(
  plays: Play[],
  playId: string,
  day: LocalDate,
  bucket: PlayBucket,
  targetIndex: number,
  updatedAt: string,
): Play[] {
  const play = plays.find((item) => item.id === playId && !item.deletedAt);
  if (!play) return plays;

  if (bucket === 'played') {
    if (play.bucket === 'played') return reorderPlays(plays, playId, bucket, targetIndex, updatedAt);
    const completed = completePlay(plays, playId, day, updatedAt);
    return play.recurrence === 'daily'
      ? completed
      : reorderPlays(completed, playId, bucket, targetIndex, updatedAt);
  }

  const playedForDay = effectivePlayBucket(play, day) === 'played';
  const reordered = reorderPlays(plays, playId, bucket, targetIndex, updatedAt);
  if (!playedForDay) return reordered;
  return reordered.map((item) => item.id === playId ? { ...item, completedOn: null, updatedAt } : item);
}

export function reorderNowPlays(
  plays: Play[],
  playId: string,
  targetIndex: number,
  updatedAt: string,
): Play[] {
  const play = plays.find((item) => item.id === playId && !item.deletedAt && item.bucket === 'now');
  if (!play) return plays;

  const nowPlays = plays
    .filter((item) => !item.deletedAt && item.id !== playId && item.bucket === 'now')
    .sort(compareNowPlayOrder);
  const insertAt = Math.min(nowPlays.length, Math.max(0, Math.round(targetIndex)));
  nowPlays.splice(insertAt, 0, play);
  const orders = new Map(nowPlays.map((item, index) => [item.id, index]));

  return plays.map((item) => orders.has(item.id) ? {
    ...item,
    nowSortOrder: orders.get(item.id)!,
    updatedAt,
  } : item);
}

export function sortNowPlaysByPursuit(
  plays: Play[],
  pursuits: Pursuit[],
  updatedAt: string,
): Play[] {
  const pursuitRanks = new Map(
    pursuits
      .filter((pursuit) => !pursuit.deletedAt)
      .sort(comparePursuitOrder)
      .map((pursuit, index) => [pursuit.id, index]),
  );
  const nowPlays = plays
    .filter((play) => !play.deletedAt && play.bucket === 'now')
    .sort((a, b) => (
      (pursuitRanks.get(a.pursuitId) ?? Number.MAX_SAFE_INTEGER)
      - (pursuitRanks.get(b.pursuitId) ?? Number.MAX_SAFE_INTEGER)
      || comparePlayOrder(a, b)
    ));
  const orders = new Map(nowPlays.map((play, index) => [play.id, index]));

  return plays.map((play) => {
    const nextOrder = orders.get(play.id);
    return nextOrder !== undefined && play.nowSortOrder !== nextOrder
      ? { ...play, nowSortOrder: nextOrder, updatedAt }
      : play;
  });
}

export function completePlay(
  plays: Play[],
  playId: string,
  day: LocalDate,
  updatedAt: string,
): Play[] {
  const play = plays.find((item) => item.id === playId && !item.deletedAt);
  if (!play || play.bucket === 'played') return plays;
  if (play.recurrence === 'daily' && play.completedOn === day) return plays;

  const completed = play.recurrence === 'daily'
    ? plays
    : reorderPlays(
      plays,
      playId,
      'played',
      plays.filter((item) => !item.deletedAt && item.id !== playId && item.pursuitId === play.pursuitId && item.bucket === 'played').length,
      updatedAt,
    );
  return completed.map((item) => item.id === playId ? { ...item, completedOn: day, updatedAt } : item);
}

export function setPlayRecurrence(
  plays: Play[],
  playId: string,
  recurrence: PlayRecurrence,
  updatedAt: string,
): Play[] {
  const play = plays.find((item) => item.id === playId && !item.deletedAt);
  if (!play || play.recurrence === recurrence) return plays;
  return plays.map((item) => item.id === playId ? { ...item, recurrence, updatedAt } : item);
}

export function softDeletePlay(plays: Play[], playId: string, deletedAt: string): Play[] {
  const play = plays.find((item) => item.id === playId && !item.deletedAt);
  if (!play) return plays;

  const remainingNow = play.bucket === 'now' ? plays
    .filter((item) => !item.deletedAt && item.id !== playId && item.bucket === 'now')
    .sort(compareNowPlayOrder) : [];
  const nowOrders = new Map(remainingNow.map((item, index) => [item.id, index]));

  return plays.map((item) => {
    if (item.id === playId) return { ...item, deletedAt, nowSortOrder: null, updatedAt: deletedAt };
    return nowOrders.has(item.id) ? { ...item, nowSortOrder: nowOrders.get(item.id)!, updatedAt: deletedAt } : item;
  });
}
