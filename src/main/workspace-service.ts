import { uploadQueuedWork } from './sync-upload';
import { CloudError, cloudFailure } from '../shared/cloud-error';
import path from 'node:path';
import { setTimeout as waitForRetry } from 'node:timers/promises';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AppCommand, AppCommandResult, AppEvent, AppState, WorkspaceEvent } from '../shared/api';
import type { AppPreferences, DomainCommand, DoerBackupV1, LocalDate, TimerState } from '../shared/types';
import { backupSummary, createBackup, parseBackup, parseBackupText } from '../shared/backup';
import { localAccount, localSync, entityTables, stateKey, type AccountState, type CloudSnapshot, type MutationOutcome, type RestorePreview, type SyncConflict, type SyncState, type WorkspaceState } from '../shared/sync';
import { parseDomainCommand } from '../domain/commands';
import { toLocalDate } from '../shared/date';
import { CloudClient, cloudConfig, type CloudConfig, type SessionEncryption } from './cloud-client';
import { WorkspaceDatabase, defaultPreferences, emptyTimer } from './workspace-database';
import { migrateLegacy } from './legacy-migration';
import { TimerController } from './timer-controller';

interface Options { userDataPath: string; today: LocalDate; encryption: SessionEncryption; config?: CloudConfig; clock?: () => number }
interface SavedRestore { preview: RestorePreview; backup: DoerBackupV1; userId: string }
export class WorkspaceService {
  private store!: WorkspaceDatabase;
  private local!: WorkspaceDatabase;
  private timer!: TimerController;
  private preferences: AppPreferences = { ...defaultPreferences };
  private account: AccountState = localAccount();
  private sync: SyncState = localSync();
  private epoch = 0;
  private readonly listeners = new Set<(event: AppEvent) => void>();
  private disposeWatch?: () => void;
  private disposeStatus?: () => void;
  private connectionAbort?: AbortController;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private lastSignedInId: string | null = null;
  private readonly cloud: CloudClient;
  private readonly clock: () => number;
  private lifecycle: Promise<unknown> = Promise.resolve();
  private closed = false;
  private networkGeneration = 0;
  private authQueue: Promise<unknown> = Promise.resolve();
  private resumeInFlight?: Promise<void>;
  private bootstrapPending = false;
  private bootstrapRetry?: ReturnType<typeof setInterval>;
  private constructor(private readonly options: Options) {
    this.clock = options.clock ?? Date.now;
    this.cloud = new CloudClient(options.config ?? cloudConfig(), options.userDataPath, options.encryption);
  }
  static async open(options: Options): Promise<WorkspaceService> {
    const service = new WorkspaceService(options);
    service.local = await WorkspaceDatabase.open(path.join(options.userDataPath, 'workspaces', 'local.sqlite3'), null);
    await migrateLegacy(path.join(options.userDataPath, 'doer.sqlite3'), service.local, options.today);
    service.preferences = await service.local.setting('preferences', defaultPreferences);
    await service.activate(service.local, localAccount());
    service.account.configured = !!service.cloud.client;
    try {
      const account = await service.cloud.cachedAccount();
      const workspaceId = await service.local.setting<string | null>('activeAccount', null);
      if (account?.userId) {
        await service.openAccount(account, false);
        const epoch = service.epoch;
        setTimeout(() => { if (!service.closed && service.epoch === epoch) void service.resumeCloud(epoch).catch(error => { if (service.epoch === epoch && !service.closed) service.setError(error); }); }, 0);
      }
      else if (workspaceId) {
        const remembered = await service.local.setting<AccountState | null>('rememberedAccount', null);
        if (remembered?.userId === workspaceId) await service.openAccount({ ...remembered, needsSignIn: true });
      }
    } catch (error) { service.sync.error = (error as Error).message; }
    service.bootstrapRetry = setInterval(() => {
      if (service.bootstrapPending && service.account.userId && !service.account.needsSignIn && !service.closed) void service.resumeCloud(service.epoch).catch(error => service.setError(error));
    }, 30_000);
    service.bootstrapRetry.unref();
    return service;
  }
  subscribe(listener: (event: AppEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private workspace() { return { id: this.store.userId ?? 'local', epoch: this.epoch }; }
  private call<T>(action: string, input: object = {}, userId = this.store.userId, signal?: AbortSignal): Promise<T> {
    if (!userId) return Promise.reject(new Error('Sign in to access account data.'));
    return this.cloud.call<T>(action, input, userId, signal);
  }
  private emit(event: WorkspaceEvent): void { if (!this.closed) this.listeners.forEach(fn => fn({ ...event, workspace: this.workspace() })); }
  async bootstrap(): Promise<AppState> {
    const store = this.store, epoch = this.epoch;
    const domain = await store.load(this.options.today);
    if (store !== this.store || epoch !== this.epoch) return this.bootstrap();
    return { domain, preferences: { ...this.preferences }, timer: this.timer.getState(), account: { ...this.account }, sync: structuredClone(this.sync), workspace: this.workspace() };
  }
  getPreferences(): AppPreferences { return { ...this.preferences }; }
  getTimerState(): TimerState { return this.timer.getState(); }
  getTimerElapsedMs(id: string): number { return this.timer.getElapsedMs(id); }
  setToday(today: string): void { this.options.today = today; this.timer.rollover(); this.scheduleRefresh(); }
  private async activate(store: WorkspaceDatabase, account: AccountState): Promise<void> {
    this.disposeWatch?.(); this.disposeStatus?.(); this.connectionAbort?.abort();
    if (this.store) {
      if (this.store.userId) this.timer.pause();
      await this.store.serial(async () => undefined);
      await this.store.db.disconnect();
      if (this.store !== this.local) await this.store.close();
    }
    const cachedSettings = store.userId ? await store.db.getOptional<{ timezone: string }>('SELECT timezone FROM account_settings WHERE id = ?', [store.userId]) : null;
    this.resumeInFlight = undefined;
    this.epoch++; this.store = store; this.account = { ...account, timezone: cachedSettings?.timezone ?? account.timezone }; this.lastSignedInId = account.userId;
    this.bootstrapPending = !!account.userId;
    const epoch = this.epoch;
    this.timer = new TimerController(this.clock, state => {
      void store.serial(() => store.setSetting('timer', state));
      if (epoch === this.epoch) this.emit({ type: 'timerChanged', timer: state });
    }, await store.setting('timer', emptyTimer(this.options.today)));
    await store.setSetting('timer', this.timer.getState());
    this.sync = { ...localSync(), phase: account.userId ? 'offline' : 'local' };
    this.disposeWatch = store.db.onChange({ onChange: () => { if (epoch === this.epoch) this.scheduleRefresh(); } }, { tables: [...entityTables, 'account_settings', 'sync_conflicts'], throttleMs: 30 });
    this.disposeStatus = store.db.registerListener({ statusChanged: () => { if (epoch === this.epoch) void this.refreshSync().catch(error => { if (!this.closed && epoch === this.epoch) this.setError(error); }); } });
    this.emit({ type: 'workspaceChanged', state: await this.bootstrap() });
  }
  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    const epoch = this.epoch;
    this.refreshTimer = setTimeout(() => { void this.refresh(epoch).catch(error => { if (epoch === this.epoch && !this.closed) this.setError(error); }); }, 30);
  }
  private async refresh(epoch: number): Promise<void> {
    const store = this.store;
    if (store.userId) await store.serial(async () => {
      const settings = await store.db.getOptional<{ timezone: string; generation: number }>('SELECT timezone,generation FROM account_settings WHERE id = ?', [store.userId]);
      if (epoch !== this.epoch || this.closed || !settings) return;
      await store.pruneResolvedCandidates();
      if (!(await store.db.getUploadQueueStats()).count) await store.setSetting('generation', settings.generation);
      if (settings.timezone !== this.account.timezone) {
        this.account.timezone = settings.timezone; this.emit({ type: 'accountChanged', account: this.account });
      }
    });
    const data = await store.load(this.options.today);
    if (epoch !== this.epoch || this.closed) return;
    const active = this.timer.getState().active;
    if (active) {
      const block = data.blocks.find(x => x.id === active.id && !x.deletedAt);
      if (block) {
        if (active.name !== block.name || active.allocationSeconds !== block.allocationSeconds) this.timer.syncActiveBlock({ id: block.id, name: block.name, allocationSeconds: block.allocationSeconds });
      } else this.timer.removeBlock(active.id);
    }
    for (const id of Object.keys(this.timer.getState().accumulatedMsByBlock)) if (!data.blocks.some(b => b.id === id && !b.deletedAt)) this.timer.removeBlock(id);
    this.emit({ type: 'domainChanged', domain: data });
    await this.refreshSync();
  }
  private setError(error: unknown): void { this.sync = { ...this.sync, phase: 'error', error: error instanceof Error ? error.message : String(error) }; this.emit({ type: 'syncChanged', sync: this.sync }); }
  private async refreshSync(): Promise<void> {
    const store = this.store, epoch = this.epoch;
    const pending = this.account.userId ? await store.db.getUploadQueueStats() : { count: 0 };
    const records = this.account.userId ? await store.db.getAll<{ payload: string }>("SELECT payload FROM sync_conflicts WHERE status = 'open'") : [];
    const conflicts = records.map(x => JSON.parse(x.payload) as SyncConflict);
    if (epoch !== this.epoch) return;
    const recoveries = await store.setting<string[]>('recoveryIds', []);
    const recovery = recoveries.length ? await store.setting<{ reason?: string } | null>(`recovery:${recoveries[0]}`, null) : null;
    if (this.closed || epoch !== this.epoch) return;
    const status = store.db.currentStatus;
    const error = status.uploadError ?? status.downloadError;
    let phase: SyncState['phase'];
    if (!this.account.userId) phase = 'local';
    else if (this.account.needsSignIn) phase = 'needsSignIn';
    else if (conflicts.length) phase = 'conflicts';
    else if (recoveries.length || !this.cloud.config.powerSyncUrl) phase = 'error';
    else if (error || !status.connected) phase = 'offline';
    else if (!status.hasSynced || status.uploading || status.downloading || pending.count) phase = 'syncing';
    else phase = 'synced';
    this.sync = { phase, recoveryCount: recoveries.length, pendingCount: pending.count, lastSyncedAt: status.lastSyncedAt?.toISOString() ?? this.sync.lastSyncedAt, conflicts, error: !this.account.userId ? null : !this.cloud.config.powerSyncUrl ? 'PowerSync endpoint is not configured yet.' : recoveries.length ? `Saved changes need recovery. ${recovery?.reason ?? 'Save a recovery copy to inspect the retained work.'}` : error?.message ?? null };
    this.emit({ type: 'syncChanged', sync: structuredClone(this.sync) });
  }
  private async openAccount(account: AccountState, startSync = true): Promise<void> {
    if (!account.userId) throw new Error('Account identity is missing.');
    if (this.store.userId === account.userId) { this.account = { ...account, timezone: this.account.timezone }; this.emit({ type: 'accountChanged', account: this.account }); await this.connect(); return; }
    const store = await WorkspaceDatabase.open(path.join(this.options.userDataPath, 'workspaces', `${account.userId}.sqlite3`), account.userId);
    await this.activate(store, account);
    await this.local.setSetting('activeAccount', account.userId);
    await this.local.setSetting('rememberedAccount', account);
    if (startSync && !account.needsSignIn) void this.resumeCloud(this.epoch);
    this.emit({ type: 'workspaceChanged', state: await this.bootstrap() });
  }
  private resumeCloud(epoch: number): Promise<void> {
    if (this.resumeInFlight) return this.resumeInFlight;
    const operation = this.resumeCloudOperation(epoch);
    this.resumeInFlight = operation;
    void operation.finally(() => { if (this.resumeInFlight === operation) this.resumeInFlight = undefined; }).catch(() => undefined);
    return operation;
  }
  private async resumeCloudOperation(epoch: number): Promise<void> {
    const store = this.store, userId = store.userId, generation = this.networkGeneration;
    if (!userId) return;
    try {
      const snapshot = await this.call<CloudSnapshot>('metadata', { timezone: this.account.timezone }, userId);
      const apply = async () => {
        if (this.closed || this.epoch !== epoch || generation !== this.networkGeneration) return;
        this.account.timezone = snapshot.timezone;
        if ((await store.setting<number | null>('generation', null)) === null || !(await store.db.getUploadQueueStats()).count) await store.setSetting('generation', snapshot.generation);
        this.bootstrapPending = false;
        this.emit({ type: 'accountChanged', account: this.account });
      };
      await this.localOperation(apply);
      if (!this.closed && this.epoch === epoch) await this.transferLocal(store, epoch, generation);
      if (!this.closed && this.epoch === epoch) await this.connect();
    } catch (error) {
      if (this.closed || this.epoch !== epoch || generation !== this.networkGeneration) return;
      if (cloudFailure(error).kind === 'auth') { this.account.needsSignIn = true; this.emit({ type: 'accountChanged', account: this.account }); }
      this.bootstrapPending = true; this.setError(error);
      // Start the SDK's retry loop even if the first metadata request failed offline.
      if (!this.account.needsSignIn) await this.connect();
    }
  }
  private async transferLocal(store: WorkspaceDatabase, epoch: number, generation: number): Promise<void> {
    if (!store.userId) return;
    const check = () => this.assertCurrent(store, epoch, generation);
    check();
    const owner = await this.local.setting<string | null>('claimedBy', null);
    if (owner && owner !== store.userId) return;
    if (await this.local.setting('transferArchived', false)) return;
    const data = await this.local.load(this.options.today);
    if (!entityTables.some(t => data[stateKey(t)].length)) return;
    const transferId = await this.local.setting<string>('transferId', crypto.randomUUID());
    await this.local.setSetting('transferId', transferId);
    check(); await this.local.setSetting('claimedBy', store.userId);
    if (!await store.setting(`localTransferQueued:${transferId}`, false)) {
      await this.saveRecovery('before-account-transfer', createBackup(data, this.preferences, await this.local.setting('timer', emptyTimer(this.options.today))));
      // A crash after the transaction but before this marker is harmless: the same IDs are reconciled.
      await store.merge(data, this.options.today, transferId, operation => this.localOperation(async () => { check(); await operation(); }));
      check();
      await this.localOperation(async () => {
        check(); await store.setSetting('timer', await this.local.setting('timer', emptyTimer(this.options.today)));
        this.timer.replaceState(await store.setting('timer', emptyTimer(this.options.today)));
        await store.setSetting(`localTransferQueued:${transferId}`, true);
      });
    }
    // The source is archived once its complete contents are durably queued in the account database.
    // It must not remain visible after sign-out while uploads are still pending.
    await this.localOperation(async () => {
      check();
      await this.local.replaceLocal({ pursuits: [], plays: [], moves: [], statuses: [], blocks: [] }, this.options.today);
      await this.local.setSetting('timer', emptyTimer(this.options.today));
      await this.local.setSetting('transferArchived', true);
    });
  }
  private async connect(): Promise<void> {
    const store = this.store, epoch = this.epoch, userId = store.userId, generation = this.networkGeneration;
    if (!userId || this.account.needsSignIn || !this.cloud.config.powerSyncUrl) { await this.refreshSync(); return; }
    this.connectionAbort?.abort();
    const connectionAbort = this.connectionAbort = new AbortController();
    let failures = 0, retryAt = 0;
    await store.db.connect({
      fetchCredentials: async () => {
        if (this.epoch !== epoch || this.lastSignedInId !== userId) return null;
        try {
          const token = await this.cloud.token(userId);
          return this.epoch === epoch ? { endpoint: this.cloud.config.powerSyncUrl, token } : null;
        }
        catch (error) { if (this.epoch === epoch && cloudFailure(error).kind === 'auth') { this.account.needsSignIn = true; this.emit({ type: 'accountChanged', account: this.account }); } throw error; }
      },
      uploadData: async () => {
        if (this.epoch !== epoch || this.lastSignedInId !== userId) return;
        if (retryAt > Date.now()) await waitForRetry(retryAt - Date.now(), undefined, { signal: connectionAbort.signal });
        if (this.epoch !== epoch || connectionAbort.signal.aborted) return;
        try {
          await uploadQueuedWork({ store, isCurrent: () => !this.closed && this.epoch === epoch && this.networkGeneration === generation && !connectionAbort.signal.aborted,
            apply: operation => this.localOperation(operation),
            call: <T>(action: string, body: object) => this.call<T>(action, body, userId, connectionAbort.signal) });
          failures = 0; retryAt = 0;
        } catch (error) {
          const failure = cloudFailure(error);
          retryAt = Date.now() + Math.max(failure.retryAfterMs ?? 0, Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5)));
          if (this.epoch === epoch && failure.kind === 'auth') {
            this.account.needsSignIn = true; this.emit({ type: 'accountChanged', account: this.account });
          }
          throw error;
        }
        await this.refreshSync();
      },
    }, { retryDelayMs: 5000, crudUploadThrottleMs: 100 });
    await this.refreshSync();
  }
  async dispatch<C extends AppCommand>(command: C): Promise<AppCommandResult<C>> { return this.dispatchFromIpc(command) as Promise<AppCommandResult<C>>; }
  private localOperation<T>(apply: () => Promise<T>): Promise<T> {
    const operation = this.lifecycle.then(apply);
    this.lifecycle = operation.catch(() => undefined); return operation;
  }
  private assertCurrent(store: WorkspaceDatabase, epoch: number, generation: number): void {
    if (this.closed || store !== this.store || epoch !== this.epoch || generation !== this.networkGeneration) throw new CloudError('The workspace changed. Please try the action again.', 409, 'workspace_changed');
  }
  async dispatchFromIpc(value: unknown): Promise<unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid application command.');
    const { workspace: scope, ...payload } = value as AppCommand;
    const store = this.store, epoch = this.epoch, generation = this.networkGeneration;
    const check = () => {
      this.assertCurrent(store, epoch, generation);
      if (scope && (scope.id !== this.workspace().id || scope.epoch !== epoch)) throw new Error('The workspace changed. Please try the action again.');
    };
    check();
    const c = payload as AppCommand;
    if (['requestEmailCode', 'verifyEmailCode', 'signOut'].includes(c.type)) {
      const operation = this.authQueue.then(async () => {
        check();
        if (c.type === 'requestEmailCode') return this.cloud.requestCode(c.email);
        if (c.type === 'verifyEmailCode') {
          const account = await this.cloud.verifyCode(c.email, c.code);
          check(); this.connectionAbort?.abort(); await store.db.disconnect();
          return this.localOperation(async () => { check(); await this.openAccount(account); });
        }
        await this.localOperation(async () => { check(); this.timer.pause(); this.connectionAbort?.abort(); });
        await store.db.disconnect();
        await this.localOperation(async () => {
          check(); this.networkGeneration++;
          await this.local.setSetting('activeAccount', null);
          await this.activate(this.local, { ...localAccount(), configured: !!this.cloud.client });
        });
        await this.cloud.signOut();
      });
      this.authQueue = operation.catch(() => undefined); return operation;
    }
    if (c.type === 'retrySync') { this.connectionAbort?.abort(); return this.resumeCloud(epoch); }
    if (c.type === 'previewRestore') return this.previewRestore(parseBackup(c.backup));
    if (c.type === 'confirmRestore') return this.confirmRestore(c.id);
    if (c.type === 'refreshConflicts' || c.type === 'saveConflictRecovery' || c.type === 'resolveConflict' || c.type === 'setAccountTimezone') {
      const userId = store.userId;
      if (c.type === 'setAccountTimezone') {
        new Intl.DateTimeFormat('en', { timeZone: c.timezone });
        await this.call('timezone', { timezone: c.timezone }, userId);
        return this.localOperation(async () => { check(); this.account.timezone = c.timezone; this.emit({ type: 'accountChanged', account: this.account }); });
      }
      const conflicts = await this.call<SyncConflict[]>('conflicts', {}, userId);
      check();
      if (c.type === 'saveConflictRecovery') {
        const conflict = conflicts.find(x => x.id === c.id);
        if (!conflict) throw new Error('Conflict is no longer open.');
        return this.saveRecovery('conflict-recovery', conflict);
      }
      if (c.type === 'resolveConflict') {
        const conflict = conflicts.find(x => x.id === c.id);
        if (conflict) await this.saveRecovery('before-conflict-resolution', conflict);
        const resolutionKey = `resolution:${c.id}:${JSON.stringify(c)}`;
        const operationId = await store.setting(resolutionKey, crypto.randomUUID());
        await store.setSetting(resolutionKey, operationId);
        await this.call('resolve', { ...c, operationId }, userId);
        check();
        const updated = await this.call<SyncConflict[]>('conflicts', {}, userId);
        return this.localOperation(async () => { check(); this.sync.conflicts = updated; this.emit({ type: 'syncChanged', sync: structuredClone(this.sync) }); });
      }
      return this.localOperation(async () => { check(); this.sync.conflicts = conflicts; this.emit({ type: 'syncChanged', sync: structuredClone(this.sync) }); return conflicts; });
    }
    return this.localOperation(() => { check(); return this.dispatchValue(c); });
  }
  private async dispatchValue(c: AppCommand): Promise<unknown> {
    switch (c.type) {
      case 'exportSyncRecovery': {
        const ids = await this.store.setting<string[]>('recoveryIds', []);
        const records = await Promise.all(ids.map(id => this.store.setting(`recovery:${id}`, null)));
        return this.saveRecovery('sync-recovery', records);
      }
      case 'setPreferences': {
        const p = c.preferences;
        if (!p || !['dark', 'light'].includes(p.appearance) || !['ember', 'saffron', 'moss', 'cornflower'].includes(p.colorTheme) || typeof p.onboardingCompleted !== 'boolean') throw new Error('Invalid preferences.');
        this.preferences = { ...p }; await this.local.setSetting('preferences', p); this.emit({ type: 'preferencesChanged', preferences: p }); return;
      }
      case 'startTimer': return this.timer.start(await this.block(c.blockId));
      case 'pauseTimer': return this.timer.pause();
      case 'resumeTimer': return this.timer.resume();
      case 'stopTimer': return this.timer.stop();
      case 'setTimerDisplayMode': if (!['elapsed', 'remaining'].includes(c.mode)) throw new Error('Invalid timer display.'); return this.timer.setDisplayMode(c.mode);
      case 'setTimerElapsed': if (!Number.isFinite(c.elapsedMs) || c.elapsedMs < 0) throw new Error('Invalid elapsed time.'); await this.block(c.blockId); return this.timer.setElapsedMs(c.blockId, c.elapsedMs);
      default: {
        const command: DomainCommand = parseDomainCommand(c);
        if (!this.store.userId && await this.local.setting('transferArchived', false)) {
          await this.local.setSetting('transferId', crypto.randomUUID());
          await this.local.setSetting('claimedBy', null); await this.local.setSetting('transferArchived', false);
        }
        const result = await this.store.execute(command, this.options.today);
        await this.refresh(this.epoch); return result;
      }
    }
  }
  private async block(id: string) {
    const block = (await this.store.load(this.options.today)).blocks.find(x => x.id === id && !x.deletedAt);
    if (!block) throw new Error('Timer preset does not exist.'); return { id: block.id, name: block.name, allocationSeconds: block.allocationSeconds };
  }
  async currentBackup(): Promise<DoerBackupV1> { const state = await this.bootstrap(); return createBackup(state.domain, state.preferences, state.timer, new Date(this.clock()).toISOString(), this.clock()); }
  async readBackup(filename: string): Promise<DoerBackupV1> { return parseBackupText(await readFile(filename, 'utf8')); }
  async exportBackup(filename: string, scope: WorkspaceState = this.workspace()): Promise<void> {
    const backup = await this.currentBackup(), current = this.workspace();
    if (scope.id !== current.id || scope.epoch !== current.epoch) throw new Error('The workspace changed. Export the backup again.');
    await writeFile(filename, `${JSON.stringify(backup, null, 2)}\n`, { mode: 0o600 });
  }
  backupSummary(backup: DoerBackupV1) { return backupSummary(backup); }
  private async saveRecovery(label: string, value: unknown): Promise<string> {
    const directory = path.join(this.options.userDataPath, 'backups'); await mkdir(directory, { recursive: true });
    const filename = path.join(directory, `${label}-${Date.now()}-${crypto.randomUUID()}.json`);
    await writeFile(filename, JSON.stringify(value, null, 2), { mode: 0o600 }); return filename;
  }
  async previewRestore(backup: DoerBackupV1): Promise<RestorePreview> {
    if (!this.account.userId) throw new Error('Sign in before previewing an account restore.');
    const store = this.store, epoch = this.epoch, generation = this.networkGeneration, userId = store.userId;
    const snapshot = await this.call<CloudSnapshot>('snapshot', {}, userId);
    this.assertCurrent(store, epoch, generation);
    const localBackupPath = await this.saveRecovery('before-account-restore-local', await this.currentBackup());
    const cloudBackupPath = await this.saveRecovery('before-account-restore-cloud', createBackup({ ...snapshot.data, today: this.options.today, earliestRecordedDay: this.options.today, revision: snapshot.revision }, this.preferences, emptyTimer(this.options.today)));
    const preview: RestorePreview = { id: crypto.randomUUID(), email: this.account.email ?? this.account.userId, revision: snapshot.revision, generation: snapshot.generation, localBackupPath, cloudBackupPath, counts: Object.fromEntries(entityTables.map(table => [table, backup.data[stateKey(table)].length])) as RestorePreview['counts'] };
    await this.localOperation(async () => { this.assertCurrent(store, epoch, generation); await store.setSetting('restore', { preview, backup, userId: userId! } satisfies SavedRestore); });
    return preview;
  }
  async confirmRestore(id: string): Promise<void> {
    const store = this.store, epoch = this.epoch, generation = this.networkGeneration;
    const saved = await store.setting<SavedRestore | null>('restore', null);
    if (!saved || saved.preview.id !== id || saved.userId !== this.account.userId) throw new Error('Restore preview has expired. Select the backup again.');
    const result = await this.call<MutationOutcome>('restore', { id, revision: saved.preview.revision, generation: saved.preview.generation, backup: saved.backup }, store.userId);
    this.assertCurrent(store, epoch, generation); this.connectionAbort?.abort();
    // Drain the SDK outside the local queue: an upload may be waiting to apply its receipt there.
    await store.db.disconnect();
    await this.localOperation(async () => {
      this.assertCurrent(store, epoch, generation); this.networkGeneration++;
      // Preserve pending candidate values before clearing optimistic rows from the previous account generation.
      await this.saveRecovery('pre-restore-pending', { data: await this.currentBackup(), pending: await this.store.db.getAll('SELECT * FROM ps_crud'), candidates: await this.store.db.getAll("SELECT id,value FROM local_settings WHERE id LIKE 'mutation:%' OR id LIKE 'wire:%' OR id LIKE 'recovery:%'") });
      await this.store.db.disconnectAndClear({ clearLocal: false });
      await store.db.execute("DELETE FROM local_settings WHERE id LIKE 'mutation:%' OR id LIKE 'wire:%' OR id LIKE 'receipt:%'");
      await store.setSetting('blockedTargets', []); await store.setSetting('conflictBlocks', []);
      await this.store.setSetting('generation', result.generation);
      await this.applyLocalBackupState(saved.backup);
      await this.store.setSetting('restore', null);
    });
    if (store === this.store && epoch === this.epoch && !this.closed) { await this.connect(); await this.refresh(this.epoch); }
  }
  private async applyLocalBackupState(backup: DoerBackupV1): Promise<void> {
    this.preferences = backup.preferences; await this.local.setSetting('preferences', this.preferences);
    const today = toLocalDate(new Date(this.clock()));
    const block = backup.data.blocks.find(x => x.id === backup.timer.activeBlockId && !x.deletedAt);
    this.timer.replaceState(backup.timer.day !== today ? emptyTimer(today) : { day: today, active: block ? { ...block, phase: 'paused', startedAtMs: null } : null, accumulatedMsByBlock: backup.timer.elapsedMsByBlock, displayMode: backup.timer.displayMode, revision: this.timer.getState().revision + 1 });
    this.emit({ type: 'preferencesChanged', preferences: this.preferences });
  }
  importBackup(backup: DoerBackupV1, scope: WorkspaceState = this.workspace()): Promise<string> {
    const operation = this.lifecycle.then(() => {
      const current = this.workspace();
      if (scope.id !== current.id || scope.epoch !== current.epoch) throw new Error('The workspace changed. Select the backup again.');
      return this.importLocalBackup(backup);
    });
    this.lifecycle = operation.catch(() => undefined); return operation;
  }
  private async importLocalBackup(backup: DoerBackupV1): Promise<string> {
    if (this.account.userId) throw new Error('Preview and confirm an account-wide restore before importing.');
    const recovery = await this.saveRecovery('doer-before-import', await this.currentBackup());
    await this.local.setSetting('transferId', crypto.randomUUID());
    await this.local.setSetting('claimedBy', null); await this.local.setSetting('transferArchived', false);
    await this.store.replaceLocal(parseBackup(backup).data, this.options.today);
    await this.applyLocalBackupState(backup); await this.refresh(this.epoch); return recovery;
  }
  async close(): Promise<void> {
    this.closed = true; this.connectionAbort?.abort(); if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (this.bootstrapRetry) clearInterval(this.bootstrapRetry);
    this.disposeWatch?.(); this.disposeStatus?.(); await this.lifecycle;
    await this.store.serial(async () => undefined); await this.store.db.disconnect();
    if (this.store !== this.local) await this.store.close();
    await this.local.close(); this.cloud.close();
  }
}
