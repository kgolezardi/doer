import { createSeedData } from './seed';
import { normalizeEntityText } from '../domain/text';
import { reorderPursuits, setPursuitArchived as archivePursuit } from '../domain/pursuit';
import {
  completePlay as completePlayState,
  reorderPlayForDay as reorderPlayForDayState,
  reorderNowPlays,
  reorderPlays,
  setPlayRecurrence as setPlayRecurrenceState,
  softDeletePlay,
} from '../domain/play';
import type {
  Block, Play, PlayBucket, PlayRecurrence, DoerRepository, DoerSnapshot, LocalDate, Move, Pursuit, StatusValue,
} from '../shared/types';

const LOCAL_USER_ID = '00000000-0000-4000-8000-000000000001';

export class InMemoryDoerRepository implements DoerRepository {
  private snapshot: DoerSnapshot;
  private listeners = new Set<() => void>();

  constructor(seed?: DoerSnapshot) {
    this.snapshot = seed ?? createSeedData();
  }

  getSnapshot = (): DoerSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private commit(next: DoerSnapshot): void {
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }

  private stamp() {
    const timestamp = new Date().toISOString();
    return {
      id: crypto.randomUUID(), userId: LOCAL_USER_ID, createdAt: timestamp, updatedAt: timestamp, deletedAt: null,
    };
  }

  async createPursuit(name: string): Promise<Pursuit> {
    const pursuit: Pursuit = {
      ...this.stamp(), name: normalizeEntityText(name), archivedAt: null,
      sortOrder: this.snapshot.pursuits.filter((item) => !item.deletedAt && !item.archivedAt).length,
    };
    this.commit({ ...this.snapshot, pursuits: [...this.snapshot.pursuits, pursuit] });
    return pursuit;
  }

  async renamePursuit(id: string, name: string): Promise<void> {
    const clean = normalizeEntityText(name);
    if (!clean) return;
    this.commit({
      ...this.snapshot,
      pursuits: this.snapshot.pursuits.map((item) => item.id === id ? { ...item, name: clean, updatedAt: new Date().toISOString() } : item),
    });
  }

  async reorderPursuit(id: string, targetIndex: number): Promise<void> {
    const pursuits = reorderPursuits(this.snapshot.pursuits, id, targetIndex, new Date().toISOString());
    if (pursuits !== this.snapshot.pursuits) this.commit({ ...this.snapshot, pursuits });
  }

  async setPursuitArchived(id: string, archived: boolean): Promise<void> {
    const pursuits = archivePursuit(this.snapshot.pursuits, id, archived, new Date().toISOString());
    if (pursuits !== this.snapshot.pursuits) this.commit({ ...this.snapshot, pursuits });
  }

  async deletePursuit(id: string): Promise<void> {
    const timestamp = new Date().toISOString();
    this.commit({
      ...this.snapshot,
      pursuits: this.snapshot.pursuits.map((item) => item.id === id ? { ...item, deletedAt: timestamp, updatedAt: timestamp } : item),
    });
  }

  async createPlay(pursuitId: string, text: string, bucket: PlayBucket): Promise<Play> {
    const play: Play = {
      ...this.stamp(), pursuitId, text: normalizeEntityText(text), bucket,
      sortOrder: this.snapshot.plays.filter((item) => !item.deletedAt && item.pursuitId === pursuitId && item.bucket === bucket).length,
      nowSortOrder: bucket === 'now'
        ? this.snapshot.plays.filter((item) => !item.deletedAt && item.bucket === 'now').length
        : null,
      recurrence: null,
      completedOn: null,
    };
    this.commit({ ...this.snapshot, plays: [...this.snapshot.plays, play] });
    return play;
  }

  async updatePlay(id: string, text: string): Promise<void> {
    const clean = normalizeEntityText(text);
    if (!clean) return;
    this.commit({
      ...this.snapshot,
      plays: this.snapshot.plays.map((item) => item.id === id ? { ...item, text: clean, updatedAt: new Date().toISOString() } : item),
    });
  }

  async movePlay(id: string, bucket: PlayBucket): Promise<void> {
    const play = this.snapshot.plays.find((item) => item.id === id && !item.deletedAt);
    if (!play) return;
    const targetLength = this.snapshot.plays.filter((item) => !item.deletedAt && item.id !== id && item.pursuitId === play.pursuitId && item.bucket === bucket).length;
    await this.reorderPlay(id, bucket, targetLength);
  }

  async reorderPlay(id: string, bucket: PlayBucket, targetIndex: number): Promise<void> {
    const plays = reorderPlays(this.snapshot.plays, id, bucket, targetIndex, new Date().toISOString());
    if (plays !== this.snapshot.plays) this.commit({ ...this.snapshot, plays });
  }

  async reorderPlayForDay(id: string, day: LocalDate, bucket: PlayBucket, targetIndex: number): Promise<void> {
    const plays = reorderPlayForDayState(this.snapshot.plays, id, day, bucket, targetIndex, new Date().toISOString());
    if (plays !== this.snapshot.plays) this.commit({ ...this.snapshot, plays });
  }

  async reorderNowPlay(id: string, targetIndex: number): Promise<void> {
    const plays = reorderNowPlays(this.snapshot.plays, id, targetIndex, new Date().toISOString());
    if (plays !== this.snapshot.plays) this.commit({ ...this.snapshot, plays });
  }

  async deletePlay(id: string): Promise<void> {
    const timestamp = new Date().toISOString();
    const plays = softDeletePlay(this.snapshot.plays, id, timestamp);
    if (plays !== this.snapshot.plays) this.commit({ ...this.snapshot, plays });
  }

  async setPlayRecurrence(id: string, recurrence: PlayRecurrence): Promise<void> {
    const plays = setPlayRecurrenceState(this.snapshot.plays, id, recurrence, new Date().toISOString());
    if (plays !== this.snapshot.plays) this.commit({ ...this.snapshot, plays });
  }

  async completePlay(id: string, day: LocalDate): Promise<void> {
    const plays = completePlayState(this.snapshot.plays, id, day, new Date().toISOString());
    if (plays !== this.snapshot.plays) this.commit({ ...this.snapshot, plays });
  }

  async setStatus(pursuitId: string, day: LocalDate, status: StatusValue): Promise<void> {
    const existing = this.snapshot.statuses.find((item) => item.pursuitId === pursuitId && item.day === day && !item.deletedAt);
    const timestamp = new Date().toISOString();
    if (status === 'nothing') {
      if (!existing) return;
      this.commit({
        ...this.snapshot,
        statuses: this.snapshot.statuses.map((item) => item.id === existing.id ? { ...item, deletedAt: timestamp, updatedAt: timestamp } : item),
      });
      return;
    }
    if (existing) {
      this.commit({
        ...this.snapshot,
        statuses: this.snapshot.statuses.map((item) => item.id === existing.id ? { ...item, status, updatedAt: timestamp } : item),
      });
      return;
    }
    this.commit({
      ...this.snapshot,
      statuses: [...this.snapshot.statuses, { ...this.stamp(), pursuitId, day, status }],
    });
  }

  async createMove(pursuitId: string, day: LocalDate, text: string): Promise<Move> {
    const move: Move = {
      ...this.stamp(), pursuitId, day, text: normalizeEntityText(text),
      sortOrder: this.snapshot.moves.filter((item) => item.pursuitId === pursuitId && item.day === day).length,
    };
    this.commit({ ...this.snapshot, moves: [...this.snapshot.moves, move] });
    return move;
  }

  async updateMove(id: string, text: string): Promise<void> {
    const clean = normalizeEntityText(text);
    if (!clean) return;
    this.commit({
      ...this.snapshot,
      moves: this.snapshot.moves.map((item) => item.id === id ? { ...item, text: clean, updatedAt: new Date().toISOString() } : item),
    });
  }

  async deleteMove(id: string): Promise<void> {
    const timestamp = new Date().toISOString();
    this.commit({
      ...this.snapshot,
      moves: this.snapshot.moves.map((item) => item.id === id ? { ...item, deletedAt: timestamp, updatedAt: timestamp } : item),
    });
  }

  async createBlock(name: string, allocationSeconds: number): Promise<Block> {
    const block: Block = {
      ...this.stamp(), name: normalizeEntityText(name), allocationSeconds: Math.max(60, Math.round(allocationSeconds)), sortOrder: this.snapshot.blocks.length,
    };
    this.commit({ ...this.snapshot, blocks: [...this.snapshot.blocks, block] });
    return block;
  }

  async updateBlock(id: string, changes: Pick<Block, 'name' | 'allocationSeconds'>): Promise<void> {
    this.commit({
      ...this.snapshot,
      blocks: this.snapshot.blocks.map((item) => item.id === id ? {
        ...item,
        name: normalizeEntityText(changes.name) || item.name,
        allocationSeconds: Math.max(60, Math.round(changes.allocationSeconds)),
        updatedAt: new Date().toISOString(),
      } : item),
    });
  }

  async deleteBlock(id: string): Promise<void> {
    const timestamp = new Date().toISOString();
    this.commit({
      ...this.snapshot,
      blocks: this.snapshot.blocks.map((item) => item.id === id ? { ...item, deletedAt: timestamp, updatedAt: timestamp } : item),
    });
  }
}

export const doerRepository = new InMemoryDoerRepository();
