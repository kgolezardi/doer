import type {
  AppPreferences, BackupActionResult, DomainCommandMap, DomainState, Mode,
  TimerDisplayMode, TimerState,
} from './types';
import type { AccountState, RestorePreview, SyncState, WorkspaceState } from './sync';

export const APP_CHANNELS = {
  bootstrap: 'app:bootstrap',
  dispatch: 'app:dispatch',
  event: 'app:event',
  importBackup: 'app:import-backup',
  exportBackup: 'app:export-backup',
} as const;

export interface AppState {
  domain: DomainState;
  preferences: AppPreferences;
  timer: TimerState;
  account: AccountState;
  sync: SyncState;
  workspace: WorkspaceState;
}

export interface AppCommandMap extends DomainCommandMap {
  requestEmailCode: { input: { email: string }; result: void };
  verifyEmailCode: { input: { email: string; code: string }; result: void };
  signOut: { input: { readonly _?: never }; result: void };
  exportSyncRecovery: { input: { readonly _?: never }; result: string };
  retrySync: { input: { readonly _?: never }; result: void };
  refreshConflicts: { input: { readonly _?: never }; result: import('./sync').SyncConflict[] };
  saveConflictRecovery: { input: { id: string }; result: string };
  setAccountTimezone: { input: { timezone: string }; result: void };
  resolveConflict: { input: { id: string; revision: number; choice: 'local' | 'cloud' | 'merged'; text?: string }; result: void };
  previewRestore: { input: { backup: import('./types').DoerBackupV1 }; result: RestorePreview };
  confirmRestore: { input: { id: string }; result: void };
  setPreferences: { input: { preferences: AppPreferences }; result: void };
  startTimer: { input: { blockId: string }; result: TimerState };
  pauseTimer: { input: { readonly _?: never }; result: TimerState };
  resumeTimer: { input: { readonly _?: never }; result: TimerState };
  stopTimer: { input: { readonly _?: never }; result: TimerState };
  setTimerDisplayMode: { input: { mode: TimerDisplayMode }; result: TimerState };
  setTimerElapsed: { input: { blockId: string; elapsedMs: number }; result: TimerState };
}

export type AppCommand = {
  [Type in keyof AppCommandMap]: { type: Type } & AppCommandMap[Type]['input'];
}[keyof AppCommandMap] & { workspace?: WorkspaceState };

export type AppCommandResult<C extends AppCommand> = AppCommandMap[C['type']]['result'];

export type WorkspaceEvent =
  | { type: 'domainChanged'; domain: DomainState }
  | { type: 'preferencesChanged'; preferences: AppPreferences }
  | { type: 'timerChanged'; timer: TimerState }
  | { type: 'workspaceChanged'; state: AppState }
  | { type: 'accountChanged'; account: AccountState }
  | { type: 'syncChanged'; sync: SyncState };

export type AppEvent = (WorkspaceEvent & { workspace: WorkspaceState }) | { type: 'navigate'; mode: Mode };

export interface DoerBridge {
  bootstrap(): Promise<AppState>;
  dispatch<C extends AppCommand>(command: C): Promise<AppCommandResult<C>>;
  subscribe(listener: (event: AppEvent) => void): () => void;
  importBackup(): Promise<BackupActionResult>;
  exportBackup(): Promise<BackupActionResult>;
}
