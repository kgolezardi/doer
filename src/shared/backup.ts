import type {
  AppPreferences, Block, DailyStatus, DomainState, BackupSummary, Move, Play, DoerBackupV1,
  PortableTimerState, Pursuit, TimerState,
} from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} has unsupported or missing fields.`);
  }
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
  return value;
}

function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be a finite number.`);
  return value;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean.`);
  return value;
}

function integer(value: unknown, label: string): number {
  const result = number(value, label);
  if (!Number.isInteger(result)) throw new Error(`${label} must be an integer.`);
  return result;
}

function uuid(value: unknown, label: string): string {
  const result = string(value, label);
  if (!UUID.test(result)) throw new Error(`${label} must be a UUID.`);
  return result;
}

function timestamp(value: unknown, label: string): string {
  const result = string(value, label);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`${label} must be an ISO timestamp.`);
  return result;
}

function localDate(value: unknown, label: string): string {
  const result = string(value, label);
  const parsed = new Date(`${result}T12:00:00`);
  if (!LOCAL_DATE.test(result) || Number.isNaN(parsed.valueOf()) || [parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()].join('-') !== result.split('-').map(Number).join('-')) {
    throw new Error(`${label} must be a valid YYYY-MM-DD date.`);
  }
  return result;
}

function oneOf<T extends string>(value: unknown, choices: readonly T[], label: string): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) throw new Error(`${label} is unsupported.`);
  return value as T;
}

const baseKeys = ['id', 'userId', 'createdAt', 'updatedAt', 'deletedAt'] as const;

function entityBase(value: Record<string, unknown>, label: string) {
  return {
    id: uuid(value.id, `${label}.id`),
    userId: uuid(value.userId, `${label}.userId`),
    createdAt: timestamp(value.createdAt, `${label}.createdAt`),
    updatedAt: timestamp(value.updatedAt, `${label}.updatedAt`),
    deletedAt: value.deletedAt === null ? null : timestamp(value.deletedAt, `${label}.deletedAt`),
  };
}

function entities<T>(value: unknown, label: string, parse: (value: unknown, label: string) => T): T[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  const result = value.map((item, index) => parse(item, `${label}[${index}]`));
  const ids = result.map((item) => (item as { id: string }).id);
  if (new Set(ids).size !== ids.length) throw new Error(`${label} contains duplicate IDs.`);
  return result;
}

function pursuit(value: unknown, label: string): Pursuit {
  const input = record(value, label);
  exactKeys(input, [...baseKeys, 'name', 'sortOrder', 'archivedAt'], label);
  return {
    ...entityBase(input, label),
    name: string(input.name, `${label}.name`),
    sortOrder: integer(input.sortOrder, `${label}.sortOrder`),
    archivedAt: input.archivedAt === null ? null : timestamp(input.archivedAt, `${label}.archivedAt`),
  };
}

function play(value: unknown, label: string): Play {
  const input = record(value, label);
  exactKeys(input, [...baseKeys, 'pursuitId', 'text', 'bucket', 'sortOrder', 'nowSortOrder', 'recurrence', 'completedOn'], label);
  return {
    ...entityBase(input, label),
    pursuitId: uuid(input.pursuitId, `${label}.pursuitId`),
    text: string(input.text, `${label}.text`),
    bucket: oneOf(input.bucket, ['now', 'later', 'played'], `${label}.bucket`),
    sortOrder: integer(input.sortOrder, `${label}.sortOrder`),
    nowSortOrder: input.nowSortOrder === null ? null : integer(input.nowSortOrder, `${label}.nowSortOrder`),
    recurrence: input.recurrence === null ? null : oneOf(input.recurrence, ['daily'] as const, `${label}.recurrence`),
    completedOn: input.completedOn === null ? null : localDate(input.completedOn, `${label}.completedOn`),
  };
}

function move(value: unknown, label: string): Move {
  const input = record(value, label);
  exactKeys(input, [...baseKeys, 'pursuitId', 'day', 'text', 'sortOrder'], label);
  return {
    ...entityBase(input, label), pursuitId: uuid(input.pursuitId, `${label}.pursuitId`),
    day: localDate(input.day, `${label}.day`), text: string(input.text, `${label}.text`),
    sortOrder: integer(input.sortOrder, `${label}.sortOrder`),
  };
}

function status(value: unknown, label: string): DailyStatus {
  const input = record(value, label);
  exactKeys(input, [...baseKeys, 'pursuitId', 'day', 'status'], label);
  return {
    ...entityBase(input, label), pursuitId: uuid(input.pursuitId, `${label}.pursuitId`),
    day: localDate(input.day, `${label}.day`), status: oneOf(input.status, ['thought', 'moved'], `${label}.status`),
  };
}

function block(value: unknown, label: string): Block {
  const input = record(value, label);
  exactKeys(input, [...baseKeys, 'name', 'allocationSeconds', 'sortOrder'], label);
  return {
    ...entityBase(input, label), name: string(input.name, `${label}.name`),
    allocationSeconds: integer(input.allocationSeconds, `${label}.allocationSeconds`),
    sortOrder: integer(input.sortOrder, `${label}.sortOrder`),
  };
}

function preferences(value: unknown): AppPreferences {
  const input = record(value, 'preferences');
  exactKeys(input, ['appearance', 'colorTheme', 'onboardingCompleted'], 'preferences');
  return {
    appearance: oneOf(input.appearance, ['dark', 'light'], 'preferences.appearance'),
    colorTheme: oneOf(input.colorTheme, ['ember', 'saffron', 'moss', 'cornflower'], 'preferences.colorTheme'),
    onboardingCompleted: boolean(input.onboardingCompleted, 'preferences.onboardingCompleted'),
  };
}

function timer(value: unknown, blockIds: Set<string>): PortableTimerState {
  const input = record(value, 'timer');
  exactKeys(input, ['day', 'activeBlockId', 'phase', 'elapsedMsByBlock', 'displayMode'], 'timer');
  const activeBlockId = input.activeBlockId === null ? null : uuid(input.activeBlockId, 'timer.activeBlockId');
  if (activeBlockId && !blockIds.has(activeBlockId)) throw new Error('timer.activeBlockId does not reference an imported block.');
  const totalsInput = record(input.elapsedMsByBlock, 'timer.elapsedMsByBlock');
  const elapsedMsByBlock: Record<string, number> = {};
  for (const [id, elapsed] of Object.entries(totalsInput)) {
    uuid(id, 'timer elapsed block ID');
    if (!blockIds.has(id)) throw new Error(`Timer elapsed value references unknown block ${id}.`);
    const parsed = integer(elapsed, `timer.elapsedMsByBlock.${id}`);
    if (parsed < 0) throw new Error('Timer elapsed values cannot be negative.');
    elapsedMsByBlock[id] = parsed;
  }
  const phase = input.phase === null ? null : oneOf(input.phase, ['running', 'paused'], 'timer.phase');
  if ((activeBlockId === null) !== (phase === null)) throw new Error('Timer active block and phase must either both be set or both be null.');
  return {
    day: localDate(input.day, 'timer.day'), activeBlockId, phase, elapsedMsByBlock,
    displayMode: oneOf(input.displayMode, ['remaining', 'elapsed'], 'timer.displayMode'),
  };
}

export function parseBackup(value: unknown): DoerBackupV1 {
  const root = record(value, 'backup');
  exactKeys(root, ['format', 'version', 'exportedAt', 'data', 'preferences', 'timer'], 'backup');
  if (root.format !== 'doer.backup' || root.version !== 1) throw new Error('Unsupported Doer backup format or version.');
  const data = record(root.data, 'data');
  exactKeys(data, ['pursuits', 'plays', 'moves', 'statuses', 'blocks'], 'data');
  const pursuits = entities(data.pursuits, 'data.pursuits', pursuit);
  const plays = entities(data.plays, 'data.plays', play);
  const moves = entities(data.moves, 'data.moves', move);
  const statuses = entities(data.statuses, 'data.statuses', status);
  const blocks = entities(data.blocks, 'data.blocks', block);
  const pursuitIds = new Set(pursuits.map((item) => item.id));
  for (const item of [...plays, ...moves, ...statuses]) {
    if (!pursuitIds.has(item.pursuitId)) throw new Error(`Record ${item.id} references an unknown pursuit.`);
  }
  const allIds = [...pursuits, ...plays, ...moves, ...statuses, ...blocks].map((item) => item.id);
  if (new Set(allIds).size !== allIds.length) throw new Error('Entity IDs must be unique across the backup.');
  return {
    format: 'doer.backup', version: 1, exportedAt: timestamp(root.exportedAt, 'exportedAt'),
    data: { pursuits, plays, moves, statuses, blocks },
    preferences: preferences(root.preferences),
    timer: timer(root.timer, new Set(blocks.map((item) => item.id))),
  };
}

export function parseBackupText(text: string): DoerBackupV1 {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('The selected file is not valid JSON.'); }
  return parseBackup(value);
}

export function backupSummary(backup: DoerBackupV1): BackupSummary {
  return {
    pursuits: backup.data.pursuits.length, plays: backup.data.plays.length,
    moves: backup.data.moves.length, statuses: backup.data.statuses.length, blocks: backup.data.blocks.length,
  };
}

export function createBackup(
  data: DomainState,
  preferencesValue: AppPreferences,
  timerState: TimerState,
  exportedAt = new Date().toISOString(),
  now = Date.now(),
): DoerBackupV1 {
  const elapsedMsByBlock = { ...timerState.accumulatedMsByBlock };
  const active = timerState.active;
  if (active?.phase === 'running' && active.startedAtMs !== null) {
    elapsedMsByBlock[active.id] = (elapsedMsByBlock[active.id] ?? 0) + Math.max(0, now - active.startedAtMs);
  }
  return {
    format: 'doer.backup', version: 1, exportedAt,
    data: {
      pursuits: structuredClone(data.pursuits), plays: structuredClone(data.plays),
      moves: structuredClone(data.moves), statuses: structuredClone(data.statuses), blocks: structuredClone(data.blocks),
    },
    preferences: { ...preferencesValue },
    timer: {
      day: timerState.day, activeBlockId: active?.id ?? null, phase: active?.phase ?? null,
      elapsedMsByBlock, displayMode: timerState.displayMode,
    },
  };
}
