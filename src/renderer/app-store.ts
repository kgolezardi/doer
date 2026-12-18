import type { AppCommand, AppCommandResult, AppEvent, AppState, DoerBridge } from '../shared/api';
import type { AppPreferences, BackupActionResult, DomainState, Mode, TimerState } from '../shared/types';
import { api } from './api';

export class RendererAppStore {
  private state?: AppState;
  private initialization?: Promise<void>;
  private unsubscribeApi?: () => void;
  private readonly pendingEvents: AppEvent[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly navigationListeners = new Set<(mode: Mode) => void>();

  constructor(private readonly bridge: DoerBridge) {}

  initialize(): Promise<void> {
    this.initialization ??= this.initializeOnce();
    return this.initialization;
  }

  getState = (): AppState => this.requireState();
  getDomain = (): DomainState => this.requireState().domain;
  getPreferences = (): AppPreferences => this.requireState().preferences;
  getTimer = (): TimerState => this.requireState().timer;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  subscribeNavigation(listener: (mode: Mode) => void): () => void {
    this.navigationListeners.add(listener);
    return () => this.navigationListeners.delete(listener);
  }

  dispatch<C extends AppCommand>(command: C): Promise<AppCommandResult<C>> {
    const workspace = this.requireState().workspace;
    return this.bridge.dispatch({ ...command, workspace });
  }

  setPreferences(preferences: AppPreferences): void {
    const current = this.requireState();
    this.state = { ...current, preferences: { ...preferences } };
    this.notify();
    void this.dispatch({ type: 'setPreferences', preferences });
  }

  importBackup(): Promise<BackupActionResult> { return this.bridge.importBackup(); }
  exportBackup(): Promise<BackupActionResult> { return this.bridge.exportBackup(); }

  private async initializeOnce(): Promise<void> {
    this.unsubscribeApi ??= this.bridge.subscribe((event) => this.receive(event));
    this.state = await this.bridge.bootstrap();
    this.pendingEvents.splice(0).forEach((event) => this.receive(event));
    this.notify();
  }

  private receive(event: AppEvent): void {
    if (!this.state) {
      this.pendingEvents.push(event);
      return;
    }
    if (event.type === 'navigate') {
      this.navigationListeners.forEach((listener) => listener(event.mode));
      return;
    }

    const current = this.requireState();
    if (event.type === 'workspaceChanged') {
      if (event.state.workspace.epoch < current.workspace.epoch) return;
      this.state = event.state; this.notify(); return;
    }
    if (event.workspace.epoch !== current.workspace.epoch || event.workspace.id !== current.workspace.id) return;
    if (event.type === 'accountChanged') { this.state = { ...current, account: event.account }; this.notify(); return; }
    if (event.type === 'syncChanged') { this.state = { ...current, sync: event.sync }; this.notify(); return; }
    if (event.type === 'domainChanged') {
      if (event.domain.revision < current.domain.revision) return;
      this.state = { ...current, domain: event.domain };
    } else if (event.type === 'preferencesChanged') {
      this.state = { ...current, preferences: event.preferences };
    } else {
      if (event.timer.revision < current.timer.revision) return;
      this.state = { ...current, timer: event.timer };
    }
    this.notify();
  }

  private requireState(): AppState {
    if (!this.state) throw new Error('The renderer application store has not been initialized.');
    return this.state;
  }

  private notify(): void { this.listeners.forEach((listener) => listener()); }
}

export const appStore = new RendererAppStore(api);
