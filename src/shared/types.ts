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

export interface DomainState {
  revision: number;
  today: LocalDate;
  earliestRecordedDay: LocalDate;
  pursuits: Pursuit[];
  plays: Play[];
  moves: Move[];
  statuses: DailyStatus[];
  blocks: Block[];
}

export interface AppPreferences {
  appearance: Appearance;
  colorTheme: ColorTheme;
  onboardingCompleted: boolean;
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

export interface TimerState {
  day: LocalDate;
  active: ActiveTimer | null;
  accumulatedMsByBlock: Record<string, number>;
  displayMode: TimerDisplayMode;
  revision: number;
}

export interface PortableTimerState {
  day: LocalDate;
  activeBlockId: string | null;
  phase: TimerPhase | null;
  elapsedMsByBlock: Record<string, number>;
  displayMode: TimerDisplayMode;
}

export interface DoerBackupV1 {
  format: 'doer.backup';
  version: 1;
  exportedAt: string;
  data: {
    pursuits: Pursuit[];
    plays: Play[];
    moves: Move[];
    statuses: DailyStatus[];
    blocks: Block[];
  };
  preferences: AppPreferences;
  timer: PortableTimerState;
}

export interface BackupSummary {
  pursuits: number;
  plays: number;
  moves: number;
  statuses: number;
  blocks: number;
}

export type BackupActionResult =
  | { status: 'cancelled' }
  | { status: 'completed'; path: string; summary: BackupSummary };

export interface DomainCommandMap {
  createPursuit: { input: { name: string }; result: Pursuit };
  renamePursuit: { input: { id: string; name: string }; result: void };
  reorderPursuit: { input: { id: string; targetIndex: number }; result: void };
  setPursuitArchived: { input: { id: string; archived: boolean }; result: void };
  deletePursuit: { input: { id: string }; result: void };
  createPlay: { input: { pursuitId: string; text: string; bucket: PlayBucket }; result: Play };
  updatePlay: { input: { id: string; text: string }; result: void };
  movePlay: { input: { id: string; bucket: PlayBucket }; result: void };
  reorderPlay: { input: { id: string; bucket: PlayBucket; targetIndex: number }; result: void };
  reorderPlayForDay: { input: { id: string; day: LocalDate; bucket: PlayBucket; targetIndex: number }; result: void };
  reorderNowPlay: { input: { id: string; targetIndex: number }; result: void };
  sortNowPlaysByPursuit: { input: { readonly _?: never }; result: void };
  deletePlay: { input: { id: string }; result: void };
  setPlayRecurrence: { input: { id: string; recurrence: PlayRecurrence }; result: void };
  completePlay: { input: { id: string; day: LocalDate }; result: void };
  setStatus: { input: { pursuitId: string; day: LocalDate; status: StatusValue }; result: void };
  createMove: { input: { pursuitId: string; day: LocalDate; text: string }; result: Move };
  updateMove: { input: { id: string; text: string }; result: void };
  deleteMove: { input: { id: string }; result: void };
  createBlock: { input: { name: string; allocationSeconds: number }; result: Block };
  updateBlock: { input: { id: string; changes: Pick<Block, 'name' | 'allocationSeconds'> }; result: void };
  deleteBlock: { input: { id: string }; result: void };
}

export type DomainCommand = {
  [Type in keyof DomainCommandMap]: { type: Type } & DomainCommandMap[Type]['input'];
}[keyof DomainCommandMap];

export type DomainCommandResult<C extends DomainCommand> = DomainCommandMap[C['type']]['result'];
