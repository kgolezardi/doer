import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, safeStorage, Tray } from 'electron';
import { APP_CHANNELS } from '../shared/api';
import type { AppEvent } from '../shared/api';
import type { AppPreferences, BackupActionResult, Mode, TimerState } from '../shared/types';
import { formatMenuBarRemaining } from '../shared/menu-timer';
import { toLocalDate } from '../shared/date';
import { WorkspaceService } from './workspace-service';

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

const dataDirectoryArgument = process.argv.find((argument) => argument.startsWith('--doer-data-dir='));
if (dataDirectoryArgument) app.setPath('userData', path.resolve(dataDirectoryArgument.slice('--doer-data-dir='.length)));
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let trayTimerInterval: ReturnType<typeof setInterval> | null = null;
let rolloverTimeout: ReturnType<typeof setTimeout> | null = null;
let appService: WorkspaceService;

const backgrounds: Record<AppPreferences['appearance'], string> = {
  dark: '#101012dd', light: '#f5f5f6dd',
};

function preloadPath(): string {
  return path.join(__dirname, 'preload.js');
}

function rendererFile(): string {
  return path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`);
}

async function loadRenderer(window: BrowserWindow): Promise<void> {
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    await window.loadURL(new URL('/', MAIN_WINDOW_VITE_DEV_SERVER_URL).toString());
  } else {
    await window.loadFile(rendererFile());
  }
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'Doer',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    vibrancy: 'under-window',
    visualEffectState: 'active',
    backgroundColor: backgrounds[appService.getPreferences().appearance],
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.once('ready-to-show', () => window.show());
  window.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on('closed', () => { mainWindow = null; });
  void loadRenderer(window);
  return window;
}

function resourcePath(filename: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, filename)
    : path.join(app.getAppPath(), 'assets', filename);
}

function createTrayImage() {
  const image = nativeImage.createFromPath(resourcePath('DoerTrayTemplate.png'));
  if (image.isEmpty()) throw new Error('Doer menu-bar icon could not be loaded.');
  image.setTemplateImage(true);
  return image;
}

function showMain(mode: Mode = 'track'): void {
  if (!appService) return;
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send(APP_CHANNELS.event, { type: 'navigate', mode } satisfies AppEvent);
}

function broadcast(event: AppEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(APP_CHANNELS.event, event);
  if (event.type === 'timerChanged') syncTrayTimer(event.timer);
  if (event.type === 'preferencesChanged') applyNativePreferences(event.preferences);
}

function applyNativePreferences(preferences: AppPreferences): void {
  nativeTheme.themeSource = preferences.appearance;
  mainWindow?.setBackgroundColor(backgrounds[preferences.appearance]);
}

function updateTrayTimerTitle(state = appService.getTimerState()): void {
  if (!tray) return;
  const active = state.active;
  if (!active) {
    tray.setTitle('');
    tray.setToolTip('Doer');
    return;
  }
  const remainingMs = active.allocationSeconds * 1000 - appService.getTimerElapsedMs(active.id);
  const remaining = formatMenuBarRemaining(remainingMs);
  tray.setTitle(remaining, { fontType: 'monospacedDigit' });
  tray.setToolTip(`${active.name} — ${remaining} remaining`);
}

function syncTrayTimer(state: TimerState): void {
  updateTrayTimerTitle(state);
  if (trayTimerInterval) {
    clearInterval(trayTimerInterval);
    trayTimerInterval = null;
  }
  if (state.active?.phase === 'running') {
    trayTimerInterval = setInterval(() => updateTrayTimerTitle(), 500);
  }
}

function installMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Doer',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'Import Backup…', accelerator: 'CommandOrControl+Shift+I', click: () => { void importBackup(); } },
        { label: 'Export Backup…', accelerator: 'CommandOrControl+Shift+E', click: () => { void exportBackup(); } },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'View',
      submenu: [
        { label: 'Plan', accelerator: 'CommandOrControl+1', click: () => showMain('plan') },
        { label: 'Track', accelerator: 'CommandOrControl+2', click: () => showMain('track') },
        { label: 'Review', accelerator: 'CommandOrControl+3', click: () => showMain('review') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function backupFilename(now = new Date()): string {
  const date = toLocalDate(now);
  const time = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  return `doer-backup-${date}-${time}.json`;
}

async function exportBackup(): Promise<BackupActionResult> {
  const workspace = (await appService.bootstrap()).workspace!;
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: 'Export Doer Backup',
    defaultPath: path.join(app.getPath('documents'), backupFilename()),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { status: 'cancelled' };
  try {
    await appService.exportBackup(result.filePath, workspace);
    return { status: 'completed', path: result.filePath, summary: appService.backupSummary(await appService.currentBackup()) };
  } catch (error) {
    await dialog.showErrorBox('Could not export backup', error instanceof Error ? error.message : String(error));
    return { status: 'cancelled' };
  }
}

async function importBackup(): Promise<BackupActionResult> {
  const workspace = (await appService.bootstrap()).workspace!;
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Import Doer Backup', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePaths[0]) return { status: 'cancelled' };
  const filePath = result.filePaths[0];
  try {
    const incoming = await appService.readBackup(filePath);
    const summary = appService.backupSummary(incoming);
    const account = (await appService.bootstrap()).account;
    const preview = account?.userId ? await appService.dispatch({ type: 'previewRestore', backup: incoming, workspace }) : null;
    const confirmation = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      title: preview ? 'Replace account data?' : 'Replace local data?',
      message: preview ? `Replace all Doer data for ${preview.email} on every connected device?` : 'Importing this backup will replace all local Doer data.',
      detail: `${summary.pursuits} pursuits, ${summary.plays} plays, ${summary.moves} moves, ${summary.statuses} statuses, and ${summary.blocks} timer presets will be imported. A recovery backup will be created first.`,
      buttons: ['Cancel', 'Replace and Import'], defaultId: 0, cancelId: 0,
    });
    if (confirmation.response !== 1) return { status: 'cancelled' };
    const backupPath = preview ? (await appService.dispatch({ type: 'confirmRestore', id: preview.id, workspace }), preview.localBackupPath) : await appService.importBackup(incoming, workspace);
    await dialog.showMessageBox(mainWindow!, {
      type: 'info', title: 'Backup imported', message: 'Your Doer backup was imported.',
      detail: `The previous data was backed up to:\n${backupPath}`, buttons: ['OK'],
    });
    return { status: 'completed', path: filePath, summary };
  } catch (error) {
    dialog.showErrorBox('Could not import backup', error instanceof Error ? error.message : String(error));
    return { status: 'cancelled' };
  }
}

function installIpc(): void {
  ipcMain.handle(APP_CHANNELS.bootstrap, () => appService.bootstrap());
  ipcMain.handle(APP_CHANNELS.dispatch, (_event, command: unknown) => appService.dispatchFromIpc(command));
  ipcMain.handle(APP_CHANNELS.importBackup, () => importBackup());
  ipcMain.handle(APP_CHANNELS.exportBackup, () => exportBackup());
}

function scheduleRollover(): void {
  if (rolloverTimeout) clearTimeout(rolloverTimeout);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
  rolloverTimeout = setTimeout(() => {
    appService.setToday(toLocalDate(new Date()));
    scheduleRollover();
  }, Math.max(1, next.getTime() - now.getTime()));
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  const today = toLocalDate(new Date());
  appService = await WorkspaceService.open({
    userDataPath: app.getPath('userData'),
    today,
    encryption: safeStorage,
  });
  appService.subscribe(broadcast);
  applyNativePreferences(appService.getPreferences());
  if (process.platform === 'darwin' && app.dock) {
    app.setActivationPolicy('regular');
    void app.dock.show().catch((error) => console.error('Doer could not show its Dock icon:', error));
  }
  installIpc();
  installMenu();
  mainWindow = createMainWindow();

  tray = new Tray(createTrayImage());
  syncTrayTimer(appService.getTimerState());
  tray.setIgnoreDoubleClickEvents(true);
  tray.on('click', () => showMain('track'));
  tray.on('right-click', () => {
    const menu = Menu.buildFromTemplate([
      { label: 'Open Doer', click: () => showMain('track') },
      { type: 'separator' },
      { role: 'quit' },
    ]);
    tray?.popUpContextMenu(menu);
  });
  powerMonitor.on('resume', () => {
    appService.setToday(toLocalDate(new Date()));
    scheduleRollover();
  });
  scheduleRollover();
}).catch((error) => {
  dialog.showErrorBox('Doer could not open its workspace', `${error instanceof Error ? error.message : String(error)}\n\nYour existing database and recovery backups remain in ${app.getPath('userData')}.`);
  app.quit();
});

app.on('activate', () => showMain('track'));
app.on('second-instance', () => { if (appService) showMain('track'); });
let serviceClosed = false;
app.on('before-quit', (event) => {
  quitting = true;
  if (trayTimerInterval) clearInterval(trayTimerInterval);
  if (rolloverTimeout) clearTimeout(rolloverTimeout);
  if (appService && !serviceClosed) {
    event.preventDefault();
    void appService.close().finally(() => { serviceClosed = true; app.quit(); });
  }
});
app.on('window-all-closed', () => undefined);
