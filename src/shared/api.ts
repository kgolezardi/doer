import type {
  AppPreferences, BackupActionResult, DomainCommandMap, DomainState, Mode,
  TimerDisplayMode, TimerState,
} from './types';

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
}

export interface AppCommandMap extends DomainCommandMap {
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
}[keyof AppCommandMap];

export type AppCommandResult<C extends AppCommand> = AppCommandMap[C['type']]['result'];

export type AppEvent =
  | { type: 'domainChanged'; domain: DomainState }
  | { type: 'preferencesChanged'; preferences: AppPreferences }
  | { type: 'timerChanged'; timer: TimerState }
  | { type: 'navigate'; mode: Mode };

export interface DoerBridge {
  bootstrap(): Promise<AppState>;
  dispatch<C extends AppCommand>(command: C): Promise<AppCommandResult<C>>;
  subscribe(listener: (event: AppEvent) => void): () => void;
  importBackup(): Promise<BackupActionResult>;
  exportBackup(): Promise<BackupActionResult>;
}
