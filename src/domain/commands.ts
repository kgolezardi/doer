import type { Block, DomainCommand, DomainState, Play, Pursuit } from '../shared/types';
import { normalizeEntityText } from './text';
import { reorderPursuits, setPursuitArchived } from './pursuit';
import { completePlay, reorderNowPlays, reorderPlayForDay, reorderPlays, setPlayRecurrence, softDeletePlay, sortNowPlaysByPursuit } from './play';

export interface CommandContext { userId: string; id: string; now: string }
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export function isUuid(value: unknown): value is string { return typeof value === 'string' && uuidPattern.test(value); }
export function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
export function parseDomainCommand(value: unknown): DomainCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid domain command.');
  const c = value as Record<string, unknown>;
  const string = (key: string) => { if (typeof c[key] !== 'string') throw new Error(`${key} must be a string.`); };
  const id = (key = 'id') => { if (!isUuid(c[key])) throw new Error(`${key} must be a UUID.`); };
  const index = () => { if (!Number.isInteger(c.targetIndex) || Number(c.targetIndex) < 0) throw new Error('Invalid target index.'); };
  const bucket = () => { if (!['now', 'later', 'played'].includes(String(c.bucket))) throw new Error('Unsupported play bucket.'); };
  const day = () => { if (!validDay(c.day)) throw new Error('Invalid local day.'); };
  switch (c.type) {
    case 'createPursuit': string('name'); break;
    case 'renamePursuit': id(); string('name'); break;
    case 'reorderPursuit': id(); index(); break;
    case 'setPursuitArchived': id(); if (typeof c.archived !== 'boolean') throw new Error('Invalid archive state.'); break;
    case 'deletePursuit': case 'deletePlay': case 'deleteMove': case 'deleteBlock': id(); break;
    case 'createPlay': id('pursuitId'); string('text'); bucket(); break;
    case 'updatePlay': case 'updateMove': id(); string('text'); break;
    case 'movePlay': id(); bucket(); break;
    case 'reorderPlay': id(); bucket(); index(); break;
    case 'reorderPlayForDay': id(); day(); bucket(); index(); break;
    case 'reorderNowPlay': id(); index(); break;
    case 'sortNowPlaysByPursuit': break;
    case 'setPlayRecurrence': id(); if (c.recurrence !== null && c.recurrence !== 'daily') throw new Error('Unsupported recurrence.'); break;
    case 'completePlay': id(); day(); break;
    case 'setStatus': id('pursuitId'); day(); if (!['nothing', 'thought', 'moved'].includes(String(c.status))) throw new Error('Unsupported status.'); break;
    case 'createMove': id('pursuitId'); day(); string('text'); break;
    case 'createBlock': string('name'); if (!Number.isFinite(c.allocationSeconds)) throw new Error('Invalid allocation.'); break;
    case 'updateBlock': {
      id(); const changes = c.changes as Partial<Block> | undefined;
      if (!changes || typeof changes.name !== 'string' || !Number.isFinite(changes.allocationSeconds)) throw new Error('Invalid timer preset.');
      break;
    }
    default: throw new Error('Unsupported domain command.');
  }
  return structuredClone(c) as unknown as DomainCommand;
}

/** Pure transition shared by the desktop and authenticated cloud mutation validator. */
export function applyDomainCommand(before: DomainState, input: unknown, context: CommandContext): { data: DomainState; result: unknown } {
  const c = parseDomainCommand(input);
  const data = structuredClone(before);
  const stamp = { id: context.id, userId: context.userId, createdAt: context.now, updatedAt: context.now, deletedAt: null };
  const clean = (value: string) => { const text = normalizeEntityText(value); if (!text) throw new Error('Text cannot be empty.'); return text; };
  const pursuit = (id: string) => { const found = data.pursuits.find(p => p.id === id && !p.deletedAt); if (!found) throw new Error('Pursuit does not exist.'); return found; };
  const item = <T extends { id: string; deletedAt: string | null }>(items: T[], id: string) => { const found = items.find(p => p.id === id && !p.deletedAt); if (!found) throw new Error('Record does not exist.'); return found; };
  let result: unknown;
  switch (c.type) {
    case 'createPursuit': {
      const created: Pursuit = { ...stamp, name: clean(c.name), sortOrder: data.pursuits.filter(p => !p.deletedAt && !p.archivedAt).length, archivedAt: null };
      data.pursuits.push(created); result = created; break;
    }
    case 'renamePursuit': Object.assign(pursuit(c.id), { name: clean(c.name), updatedAt: context.now }); break;
    case 'reorderPursuit': pursuit(c.id); data.pursuits = reorderPursuits(data.pursuits, c.id, c.targetIndex, context.now); break;
    case 'setPursuitArchived': pursuit(c.id); data.pursuits = setPursuitArchived(data.pursuits, c.id, c.archived, context.now); break;
    case 'deletePursuit': Object.assign(pursuit(c.id), { deletedAt: context.now, updatedAt: context.now }); break;
    case 'createPlay': {
      pursuit(c.pursuitId);
      const created: Play = { ...stamp, pursuitId: c.pursuitId, text: clean(c.text), bucket: c.bucket, sortOrder: data.plays.filter(p => !p.deletedAt && p.pursuitId === c.pursuitId && p.bucket === c.bucket).length, nowSortOrder: c.bucket === 'now' ? data.plays.filter(p => !p.deletedAt && p.bucket === 'now').length : null, recurrence: null, completedOn: null };
      data.plays.push(created); result = created; break;
    }
    case 'updatePlay': Object.assign(item(data.plays, c.id), { text: clean(c.text), updatedAt: context.now }); break;
    case 'movePlay': {
      const p = item(data.plays, c.id);
      data.plays = reorderPlays(data.plays, c.id, c.bucket, data.plays.filter(x => x.id !== c.id && !x.deletedAt && x.pursuitId === p.pursuitId && x.bucket === c.bucket).length, context.now); break;
    }
    case 'reorderPlay': item(data.plays, c.id); data.plays = reorderPlays(data.plays, c.id, c.bucket, c.targetIndex, context.now); break;
    case 'reorderPlayForDay': item(data.plays, c.id); data.plays = reorderPlayForDay(data.plays, c.id, c.day, c.bucket, c.targetIndex, context.now); break;
    case 'reorderNowPlay': item(data.plays, c.id); data.plays = reorderNowPlays(data.plays, c.id, c.targetIndex, context.now); break;
    case 'sortNowPlaysByPursuit': data.plays = sortNowPlaysByPursuit(data.plays, data.pursuits, context.now); break;
    case 'setPlayRecurrence': item(data.plays, c.id); data.plays = setPlayRecurrence(data.plays, c.id, c.recurrence, context.now); break;
    case 'completePlay': item(data.plays, c.id); data.plays = completePlay(data.plays, c.id, c.day, context.now); break;
    case 'deletePlay': item(data.plays, c.id); data.plays = softDeletePlay(data.plays, c.id, context.now); break;
    case 'setStatus': {
      pursuit(c.pursuitId);
      const existing = data.statuses.find(s => s.pursuitId === c.pursuitId && s.day === c.day && !s.deletedAt);
      if (existing) Object.assign(existing, { updatedAt: context.now, ...(c.status === 'nothing' ? { deletedAt: context.now } : { status: c.status }) });
      else if (c.status !== 'nothing') data.statuses.push({ ...stamp, pursuitId: c.pursuitId, day: c.day, status: c.status });
      break;
    }
    case 'createMove': {
      pursuit(c.pursuitId);
      const created = { ...stamp, pursuitId: c.pursuitId, day: c.day, text: clean(c.text), sortOrder: data.moves.filter(m => m.pursuitId === c.pursuitId && m.day === c.day && !m.deletedAt).length };
      data.moves.push(created); result = created; break;
    }
    case 'updateMove': Object.assign(item(data.moves, c.id), { text: clean(c.text), updatedAt: context.now }); break;
    case 'deleteMove': Object.assign(item(data.moves, c.id), { deletedAt: context.now, updatedAt: context.now }); break;
    case 'createBlock': {
      const created = { ...stamp, name: clean(c.name), allocationSeconds: Math.max(60, Math.round(c.allocationSeconds)), sortOrder: Math.max(-1, ...data.blocks.map(b => b.sortOrder)) + 1 };
      data.blocks.push(created); result = created; break;
    }
    case 'updateBlock': Object.assign(item(data.blocks, c.id), { name: clean(c.changes.name), allocationSeconds: Math.max(60, Math.round(c.changes.allocationSeconds)), updatedAt: context.now }); break;
    case 'deleteBlock': Object.assign(item(data.blocks, c.id), { deletedAt: context.now, updatedAt: context.now }); break;
  }
  data.revision++;
  return { data, result };
}
