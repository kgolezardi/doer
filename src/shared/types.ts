export type LocalDate = string;
export type Mode = 'plan' | 'track' | 'review';
export type Appearance = 'dark' | 'light';
export type ColorTheme = 'ember' | 'saffron' | 'moss' | 'cornflower';
export type PlayBucket = 'now' | 'later' | 'played';
export type PlayRecurrence = 'daily' | null;
export type StatusValue = 'nothing' | 'thought' | 'moved';
export type StoredStatus = Exclude<StatusValue, 'nothing'>;

export interface EntityBase {
  id: string;
  userId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Pursuit extends EntityBase {
  name: string;
  sortOrder: number;
  archivedAt: string | null;
}

export interface Play extends EntityBase {
  pursuitId: string;
  text: string;
  bucket: PlayBucket;
  sortOrder: number;
  nowSortOrder: number | null;
  recurrence: PlayRecurrence;
  completedOn: LocalDate | null;
}

export interface Move extends EntityBase {
  pursuitId: string;
  day: LocalDate;
  text: string;
  sortOrder: number;
}

export interface DailyStatus extends EntityBase {
  pursuitId: string;
  day: LocalDate;
  status: StoredStatus;
}

export interface Block extends EntityBase {
  name: string;
  allocationSeconds: number;
  sortOrder: number;
}

export interface DoerSnapshot {
  demoToday: LocalDate;
  minDay: LocalDate;
  pursuits: Pursuit[];
  plays: Play[];
  moves: Move[];
  statuses: DailyStatus[];
  blocks: Block[];
}

export interface DoerRepository {
  getSnapshot(): DoerSnapshot;
  subscribe(listener: () => void): () => void;
  createPursuit(name: string): Promise<Pursuit>;
  renamePursuit(id: string, name: string): Promise<void>;
  reorderPursuit(id: string, targetIndex: number): Promise<void>;
  setPursuitArchived(id: string, archived: boolean): Promise<void>;
  deletePursuit(id: string): Promise<void>;
  createPlay(pursuitId: string, text: string, bucket: PlayBucket): Promise<Play>;
  updatePlay(id: string, text: string): Promise<void>;
  movePlay(id: string, bucket: PlayBucket): Promise<void>;
  reorderPlay(id: string, bucket: PlayBucket, targetIndex: number): Promise<void>;
  reorderPlayForDay(id: string, day: LocalDate, bucket: PlayBucket, targetIndex: number): Promise<void>;
  reorderNowPlay(id: string, targetIndex: number): Promise<void>;
  deletePlay(id: string): Promise<void>;
  setPlayRecurrence(id: string, recurrence: PlayRecurrence): Promise<void>;
  completePlay(id: string, day: LocalDate): Promise<void>;
  setStatus(pursuitId: string, day: LocalDate, status: StatusValue): Promise<void>;
  createMove(pursuitId: string, day: LocalDate, text: string): Promise<Move>;
  updateMove(id: string, text: string): Promise<void>;
  deleteMove(id: string): Promise<void>;
  createBlock(name: string, allocationSeconds: number): Promise<Block>;
  updateBlock(id: string, changes: Pick<Block, 'name' | 'allocationSeconds'>): Promise<void>;
  deleteBlock(id: string): Promise<void>;
}

export type TimerPhase = 'running' | 'paused';
export type TimerDisplayMode = 'remaining' | 'elapsed';

export interface TimerBlockMeta {
  id: string;
  name: string;
  allocationSeconds: number;
}

export interface ActiveTimer extends TimerBlockMeta {
  phase: TimerPhase;
  startedAtMs: number | null;
}

export interface TimerSnapshot {
  active: ActiveTimer | null;
  accumulatedMsByBlock: Record<string, number>;
  displayMode: TimerDisplayMode;
  revision: number;
}

export interface TimerBridge {
  getSnapshot(): Promise<TimerSnapshot>;
  subscribe(listener: (snapshot: TimerSnapshot) => void): () => void;
  start(block: TimerBlockMeta): Promise<TimerSnapshot>;
  pause(): Promise<TimerSnapshot>;
  resume(): Promise<TimerSnapshot>;
  stop(): Promise<TimerSnapshot>;
  setDisplayMode(mode: TimerDisplayMode): Promise<TimerSnapshot>;
  syncActiveBlock(block: TimerBlockMeta): Promise<TimerSnapshot>;
}

export interface AppBridge {
  onNavigate(listener: (mode: Mode) => void): () => void;
  setAppearance(appearance: Appearance, colorTheme: ColorTheme): Promise<void>;
}

export interface DoerBridge {
  timer: TimerBridge;
  app: AppBridge;
}
