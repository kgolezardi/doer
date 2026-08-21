import type { Play, Pursuit } from '../shared/types';

const playBucketRank: Record<Play['bucket'], number> = {
  now: 0,
  later: 1,
  played: 2,
};

export function comparePursuitOrder(a: Pursuit, b: Pursuit): number {
  const archiveDifference = Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt));
  return archiveDifference
    || a.sortOrder - b.sortOrder
    || a.createdAt.localeCompare(b.createdAt)
    || a.id.localeCompare(b.id);
}

export function comparePlayOrder(a: Play, b: Play): number {
  return playBucketRank[a.bucket] - playBucketRank[b.bucket]
    || a.sortOrder - b.sortOrder
    || a.createdAt.localeCompare(b.createdAt)
    || a.id.localeCompare(b.id);
}

export function compareNowPlayOrder(a: Play, b: Play): number {
  return (a.nowSortOrder ?? Number.MAX_SAFE_INTEGER) - (b.nowSortOrder ?? Number.MAX_SAFE_INTEGER)
    || a.createdAt.localeCompare(b.createdAt)
    || a.id.localeCompare(b.id);
}
