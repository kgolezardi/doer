import { LOCAL_USER_ID } from '../shared/constants';
import { normalizeEntityText } from '../domain/text';
import { reorderPursuits, setPursuitArchived as archivePursuit } from '../domain/pursuit';
import {
  completePlay as completePlayState,
  reorderPlayForDay as reorderPlayForDayState,
  reorderNowPlays,
  sortNowPlaysByPursuit,
  reorderPlays,
  setPlayRecurrence as setPlayRecurrenceState,
  softDeletePlay,
} from '../domain/play';
import type {
  Block, DomainCommand, DomainCommandResult, DomainState, LocalDate, Move, Play, Pursuit,
} from '../shared/types';
import { SqliteDatabase } from './sqlite-database';

type EntityStamp = Pick<Pursuit, 'id' | 'userId' | 'createdAt' | 'updatedAt' | 'deletedAt'>;
export interface IpcDomainExecution { result: unknown; deletedBlockId: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function inputRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid domain command.');
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
  return value;
}

function numeric(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be a number.`);
  return value;
}

function integer(value: unknown, label: string): number {
  const result = numeric(value, label);
  if (!Number.isInteger(result)) throw new Error(`${label} must be an integer.`);
  return result;
}

function identifier(value: unknown, label: string): string {
  const result = text(value, label);
  if (!UUID.test(result)) throw new Error(`${label} must be a UUID.`);
  return result;
}

function day(value: unknown, label: string): LocalDate {
  const result = text(value, label);
  const date = new Date(`${result}T12:00:00`);
  if (!DATE.test(result) || Number.isNaN(date.valueOf())) throw new Error(`${label} must be a local date.`);
  return result;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean.`);
  return value;
}

function bucket(value: unknown): Play['bucket'] {
  const result = text(value, 'bucket');
  if (result !== 'now' && result !== 'later' && result !== 'played') throw new Error('Unsupported play bucket.');
  return result;
}

export class SqliteDomainService {
  private listeners = new Set<() => void>();

  constructor(private readonly database: SqliteDatabase, private today: LocalDate) {}

  getData = (): DomainState => this.database.loadDomainState(this.today);

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  setToday(today: LocalDate): void {
    if (this.today === today) return;
    this.today = today;
    this.notify();
  }

  refresh(): void { this.notify(); }

  async execute<C extends DomainCommand>(command: C): Promise<DomainCommandResult<C>> {
    return this.executeValue(command).result as DomainCommandResult<C>;
  }

  async executeFromIpc(value: unknown): Promise<IpcDomainExecution> {
    return this.executeValue(value);
  }

  private executeValue(value: unknown): IpcDomainExecution {
    const command = inputRecord(value);
    const type = text(command.type, 'type');
    const id = () => identifier(command.id, 'id');
    let result: unknown;
    let deletedBlockId: string | null = null;
    switch (type) {
      case 'createPursuit': result = this.createPursuit(text(command.name, 'name')); break;
      case 'renamePursuit': this.renamePursuit(id(), text(command.name, 'name')); break;
      case 'reorderPursuit': this.reorderPursuit(id(), integer(command.targetIndex, 'targetIndex')); break;
      case 'setPursuitArchived': this.setPursuitArchived(id(), boolean(command.archived, 'archived')); break;
      case 'deletePursuit': this.deletePursuit(id()); break;
      case 'createPlay': result = this.createPlay(identifier(command.pursuitId, 'pursuitId'), text(command.text, 'text'), bucket(command.bucket)); break;
      case 'updatePlay': this.updatePlay(id(), text(command.text, 'text')); break;
      case 'movePlay': this.movePlay(id(), bucket(command.bucket)); break;
      case 'reorderPlay': this.reorderPlay(id(), bucket(command.bucket), integer(command.targetIndex, 'targetIndex')); break;
      case 'reorderPlayForDay': this.reorderPlayForDay(id(), day(command.day, 'day'), bucket(command.bucket), integer(command.targetIndex, 'targetIndex')); break;
      case 'reorderNowPlay': this.reorderNowPlay(id(), integer(command.targetIndex, 'targetIndex')); break;
      case 'sortNowPlaysByPursuit': this.sortNowPlaysByPursuit(); break;
      case 'deletePlay': this.deletePlay(id()); break;
      case 'setPlayRecurrence': {
        if (command.recurrence !== null && command.recurrence !== 'daily') throw new Error('Unsupported recurrence.');
        this.setPlayRecurrence(id(), command.recurrence);
        break;
      }
      case 'completePlay': this.completePlay(id(), day(command.day, 'day')); break;
      case 'setStatus': {
        const status = text(command.status, 'status');
        if (status !== 'nothing' && status !== 'thought' && status !== 'moved') throw new Error('Unsupported status.');
        this.setStatus(identifier(command.pursuitId, 'pursuitId'), day(command.day, 'day'), status);
        break;
      }
      case 'createMove': result = this.createMove(identifier(command.pursuitId, 'pursuitId'), day(command.day, 'day'), text(command.text, 'text')); break;
      case 'updateMove': this.updateMove(id(), text(command.text, 'text')); break;
      case 'deleteMove': this.deleteMove(id()); break;
      case 'createBlock': result = this.createBlock(text(command.name, 'name'), numeric(command.allocationSeconds, 'allocationSeconds')); break;
      case 'updateBlock': {
        const changes = inputRecord(command.changes);
        this.updateBlock(id(), {
          name: text(changes.name, 'changes.name'),
          allocationSeconds: numeric(changes.allocationSeconds, 'changes.allocationSeconds'),
        });
        break;
      }
      case 'deleteBlock': deletedBlockId = id(); this.deleteBlock(deletedBlockId); break;
      default: throw new Error(`Unsupported domain command: ${type}`);
    }
    this.notify();
    return { result, deletedBlockId };
  }

  private notify(): void { this.listeners.forEach((listener) => listener()); }

  private stamp(): EntityStamp {
    const timestamp = new Date().toISOString();
    return {
      id: crypto.randomUUID(), userId: LOCAL_USER_ID, createdAt: timestamp, updatedAt: timestamp, deletedAt: null,
    };
  }

  private createPursuit(name: string): Pursuit {
    return this.database.write(() => {
      const row = this.database.connection.prepare(
        'SELECT COUNT(*) AS count FROM pursuits WHERE deleted_at IS NULL AND archived_at IS NULL',
      ).get() as { count: number };
      const pursuit: Pursuit = { ...this.stamp(), name: normalizeEntityText(name), sortOrder: Number(row.count), archivedAt: null };
      this.database.connection.prepare('INSERT INTO pursuits VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(pursuit.id, pursuit.userId, pursuit.createdAt, pursuit.updatedAt, pursuit.deletedAt, pursuit.name, pursuit.sortOrder, pursuit.archivedAt);
      return pursuit;
    });
  }

  private renamePursuit(id: string, name: string): void {
    const clean = normalizeEntityText(name);
    if (!clean) return;
    this.database.write(() => this.database.connection.prepare(
      'UPDATE pursuits SET name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).run(clean, new Date().toISOString(), id));
  }

  private reorderPursuit(id: string, targetIndex: number): void {
    const before = this.database.loadPursuits();
    const after = reorderPursuits(before, id, targetIndex, new Date().toISOString());
    this.persistPursuitChanges(before, after);
  }

  private setPursuitArchived(id: string, archived: boolean): void {
    const before = this.database.loadPursuits();
    const after = archivePursuit(before, id, archived, new Date().toISOString());
    this.persistPursuitChanges(before, after);
  }

  private persistPursuitChanges(before: Pursuit[], after: Pursuit[]): void {
    const changed = after.filter((item, index) => item !== before[index]);
    if (!changed.length) return;
    this.database.write(() => {
      const statement = this.database.connection.prepare(
        'UPDATE pursuits SET sort_order = ?, archived_at = ?, updated_at = ? WHERE id = ?',
      );
      changed.forEach((item) => statement.run(item.sortOrder, item.archivedAt, item.updatedAt, item.id));
    });
  }

  private deletePursuit(id: string): void {
    const timestamp = new Date().toISOString();
    this.database.write(() => this.database.connection.prepare(
      'UPDATE pursuits SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).run(timestamp, timestamp, id));
  }

  private createPlay(pursuitId: string, text: string, bucket: Play['bucket']): Play {
    return this.database.write(() => {
      const local = this.database.connection.prepare(
        'SELECT COUNT(*) AS count FROM plays WHERE deleted_at IS NULL AND pursuit_id = ? AND bucket = ?',
      ).get(pursuitId, bucket) as { count: number };
      const global = bucket === 'now' ? this.database.connection.prepare(
        "SELECT COUNT(*) AS count FROM plays WHERE deleted_at IS NULL AND bucket = 'now'",
      ).get() as { count: number } : null;
      const play: Play = {
        ...this.stamp(), pursuitId, text: normalizeEntityText(text), bucket, sortOrder: Number(local.count),
        nowSortOrder: global ? Number(global.count) : null, recurrence: null, completedOn: null,
      };
      this.database.connection.prepare('INSERT INTO plays VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(play.id, play.userId, play.createdAt, play.updatedAt, play.deletedAt, play.pursuitId, play.text, play.bucket, play.sortOrder, play.nowSortOrder, play.recurrence, play.completedOn);
      return play;
    });
  }

  private updatePlay(id: string, text: string): void {
    const clean = normalizeEntityText(text);
    if (!clean) return;
    this.database.write(() => this.database.connection.prepare(
      'UPDATE plays SET text = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).run(clean, new Date().toISOString(), id));
  }

  private movePlay(id: string, bucket: Play['bucket']): void {
    const plays = this.database.loadPlays();
    const play = plays.find((item) => item.id === id && !item.deletedAt);
    if (!play) return;
    const targetLength = plays.filter((item) => !item.deletedAt && item.id !== id && item.pursuitId === play.pursuitId && item.bucket === bucket).length;
    this.persistPlayChanges(plays, reorderPlays(plays, id, bucket, targetLength, new Date().toISOString()));
  }

  private reorderPlay(id: string, bucket: Play['bucket'], targetIndex: number): void {
    const plays = this.database.loadPlays();
    this.persistPlayChanges(plays, reorderPlays(plays, id, bucket, targetIndex, new Date().toISOString()));
  }

  private reorderPlayForDay(id: string, day: LocalDate, bucket: Play['bucket'], targetIndex: number): void {
    const plays = this.database.loadPlays();
    this.persistPlayChanges(plays, reorderPlayForDayState(plays, id, day, bucket, targetIndex, new Date().toISOString()));
  }

  private reorderNowPlay(id: string, targetIndex: number): void {
    const plays = this.database.loadPlays();
    this.persistPlayChanges(plays, reorderNowPlays(plays, id, targetIndex, new Date().toISOString()));
  }

  private sortNowPlaysByPursuit(): void {
    const plays = this.database.loadPlays();
    this.persistPlayChanges(plays, sortNowPlaysByPursuit(plays, this.database.loadPursuits(), new Date().toISOString()));
  }

  private deletePlay(id: string): void {
    const plays = this.database.loadPlays();
    this.persistPlayChanges(plays, softDeletePlay(plays, id, new Date().toISOString()));
  }

  private setPlayRecurrence(id: string, recurrence: Play['recurrence']): void {
    const plays = this.database.loadPlays();
    this.persistPlayChanges(plays, setPlayRecurrenceState(plays, id, recurrence, new Date().toISOString()));
  }

  private completePlay(id: string, day: LocalDate): void {
    const plays = this.database.loadPlays();
    this.persistPlayChanges(plays, completePlayState(plays, id, day, new Date().toISOString()));
  }

  private persistPlayChanges(before: Play[], after: Play[]): void {
    const changed = after.filter((item, index) => item !== before[index]);
    if (!changed.length) return;
    this.database.write(() => {
      const statement = this.database.connection.prepare(`
        UPDATE plays SET updated_at = ?, deleted_at = ?, bucket = ?, sort_order = ?,
          now_sort_order = ?, recurrence = ?, completed_on = ? WHERE id = ?
      `);
      changed.forEach((item) => statement.run(
        item.updatedAt, item.deletedAt, item.bucket, item.sortOrder,
        item.nowSortOrder, item.recurrence, item.completedOn, item.id,
      ));
    });
  }

  private setStatus(pursuitId: string, day: LocalDate, status: 'nothing' | 'thought' | 'moved'): void {
    const timestamp = new Date().toISOString();
    const existing = this.database.connection.prepare(`
      SELECT id FROM daily_statuses
      WHERE user_id = ? AND pursuit_id = ? AND day = ? AND deleted_at IS NULL
    `).get(LOCAL_USER_ID, pursuitId, day) as { id: string } | undefined;
    if (status === 'nothing') {
      if (!existing) return;
      this.database.write(() => this.database.connection.prepare(
        'UPDATE daily_statuses SET deleted_at = ?, updated_at = ? WHERE id = ?',
      ).run(timestamp, timestamp, existing.id));
    } else if (existing) {
      this.database.write(() => this.database.connection.prepare(
        'UPDATE daily_statuses SET status = ?, updated_at = ? WHERE id = ?',
      ).run(status, timestamp, existing.id));
    } else {
      const stamp = this.stamp();
      this.database.write(() => this.database.connection.prepare('INSERT INTO daily_statuses VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(stamp.id, stamp.userId, stamp.createdAt, stamp.updatedAt, stamp.deletedAt, pursuitId, day, status));
    }
  }

  private createMove(pursuitId: string, day: LocalDate, text: string): Move {
    return this.database.write(() => {
      const row = this.database.connection.prepare(`
        SELECT COUNT(*) AS count FROM moves
        WHERE pursuit_id = ? AND day = ? AND deleted_at IS NULL
      `).get(pursuitId, day) as { count: number };
      const move: Move = { ...this.stamp(), pursuitId, day, text: normalizeEntityText(text), sortOrder: Number(row.count) };
      this.database.connection.prepare('INSERT INTO moves VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(move.id, move.userId, move.createdAt, move.updatedAt, move.deletedAt, move.pursuitId, move.day, move.text, move.sortOrder);
      return move;
    });
  }

  private updateMove(id: string, text: string): void {
    const clean = normalizeEntityText(text);
    if (!clean) return;
    this.database.write(() => this.database.connection.prepare(
      'UPDATE moves SET text = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).run(clean, new Date().toISOString(), id));
  }

  private deleteMove(id: string): void {
    const timestamp = new Date().toISOString();
    this.database.write(() => this.database.connection.prepare(
      'UPDATE moves SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).run(timestamp, timestamp, id));
  }

  private createBlock(name: string, allocationSeconds: number): Block {
    return this.database.write(() => {
      const row = this.database.connection.prepare(
        'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM blocks',
      ).get() as { next_order: number };
      const block: Block = {
        ...this.stamp(), name: normalizeEntityText(name), allocationSeconds: Math.max(60, Math.round(allocationSeconds)),
        sortOrder: Number(row.next_order),
      };
      this.database.connection.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(block.id, block.userId, block.createdAt, block.updatedAt, block.deletedAt, block.name, block.allocationSeconds, block.sortOrder);
      return block;
    });
  }

  private updateBlock(id: string, changes: Pick<Block, 'name' | 'allocationSeconds'>): void {
    const clean = normalizeEntityText(changes.name);
    this.database.write(() => this.database.connection.prepare(`
      UPDATE blocks SET name = CASE WHEN ? = '' THEN name ELSE ? END,
        allocation_seconds = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL
    `).run(clean, clean, Math.max(60, Math.round(changes.allocationSeconds)), new Date().toISOString(), id));
  }

  private deleteBlock(id: string): void {
    const timestamp = new Date().toISOString();
    this.database.write(() => this.database.connection.prepare(
      'UPDATE blocks SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).run(timestamp, timestamp, id));
  }
}
