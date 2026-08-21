import type { Pursuit } from '../shared/types';
import { comparePursuitOrder } from './order';

export function reorderPursuits(
  pursuits: Pursuit[],
  pursuitId: string,
  targetIndex: number,
  updatedAt: string,
): Pursuit[] {
  const pursuit = pursuits.find((item) => item.id === pursuitId && !item.deletedAt);
  if (!pursuit) return pursuits;

  const archived = Boolean(pursuit.archivedAt);
  const siblings = pursuits
    .filter((item) => !item.deletedAt && item.id !== pursuitId && Boolean(item.archivedAt) === archived)
    .sort(comparePursuitOrder);
  const insertAt = Math.min(siblings.length, Math.max(0, Math.round(targetIndex)));
  siblings.splice(insertAt, 0, pursuit);
  const orders = new Map(siblings.map((item, index) => [item.id, index]));

  return pursuits.map((item) => orders.has(item.id) ? {
    ...item,
    sortOrder: orders.get(item.id)!,
    updatedAt,
  } : item);
}

export function setPursuitArchived(
  pursuits: Pursuit[],
  pursuitId: string,
  archived: boolean,
  updatedAt: string,
): Pursuit[] {
  const pursuit = pursuits.find((item) => item.id === pursuitId && !item.deletedAt);
  if (!pursuit || Boolean(pursuit.archivedAt) === archived) return pursuits;

  const source = pursuits
    .filter((item) => !item.deletedAt && item.id !== pursuitId && Boolean(item.archivedAt) === Boolean(pursuit.archivedAt))
    .sort(comparePursuitOrder);
  const target = pursuits
    .filter((item) => !item.deletedAt && item.id !== pursuitId && Boolean(item.archivedAt) === archived)
    .sort(comparePursuitOrder);
  const orders = new Map<string, number>();
  source.forEach((item, index) => orders.set(item.id, index));
  target.forEach((item, index) => orders.set(item.id, index));
  orders.set(pursuitId, target.length);

  return pursuits.map((item) => {
    if (!orders.has(item.id)) return item;
    return {
      ...item,
      sortOrder: orders.get(item.id)!,
      archivedAt: item.id === pursuitId ? (archived ? updatedAt : null) : item.archivedAt,
      updatedAt,
    };
  });
}
