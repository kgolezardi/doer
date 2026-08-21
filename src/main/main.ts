import path from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, Tray } from 'electron';
import type { Appearance, ColorTheme, Mode, TimerBlockMeta, TimerDisplayMode, TimerSnapshot } from '../shared/types';
import { formatMenuBarRemaining } from '../shared/menu-timer';
import { TimerController } from './timer-controller';

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let trayTimerInterval: ReturnType<typeof setInterval> | null = null;

const timerController = new TimerController(Date.now, (snapshot) => {
  broadcastTimer(snapshot);
});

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
    backgroundColor: '#12141bdd',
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
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('app:navigate', mode);
}

function broadcastTimer(snapshot: TimerSnapshot): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('timer:snapshot', snapshot);
  syncTrayTimer(snapshot);
}

function updateTrayTimerTitle(snapshot = timerController.getSnapshot()): void {
  if (!tray) return;
  const active = snapshot.active;
  if (!active) {
    tray.setTitle('');
    tray.setToolTip('Doer');
    return;
  }
  const remainingMs = active.allocationSeconds * 1000 - timerController.getElapsedMs(active.id);
  const remaining = formatMenuBarRemaining(remainingMs);
  tray.setTitle(remaining, { fontType: 'monospacedDigit' });
  tray.setToolTip(`${active.name} — ${remaining} remaining`);
}

function syncTrayTimer(snapshot: TimerSnapshot): void {
  updateTrayTimerTitle(snapshot);
  if (trayTimerInterval) {
    clearInterval(trayTimerInterval);
    trayTimerInterval = null;
  }
  if (snapshot.active?.phase === 'running') {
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

function installIpc(): void {
  ipcMain.handle('app:set-appearance', (_event, appearance: Appearance, colorTheme: ColorTheme) => {
    if (appearance !== 'dark' && appearance !== 'light') throw new Error('Unsupported appearance');
    if (!['ember', 'saffron', 'moss', 'cornflower'].includes(colorTheme)) throw new Error('Unsupported color theme');
    nativeTheme.themeSource = appearance;
    const backgrounds: Record<Appearance, Record<ColorTheme, string>> = {
      dark: { ember: '#101012dd', saffron: '#101012dd', moss: '#101012dd', cornflower: '#101012dd' },
      light: { ember: '#f5f5f6dd', saffron: '#f5f5f6dd', moss: '#f5f5f6dd', cornflower: '#f5f5f6dd' },
    };
    mainWindow?.setBackgroundColor(backgrounds[appearance][colorTheme]);
  });
  ipcMain.handle('timer:get', () => timerController.getSnapshot());
  ipcMain.handle('timer:start', (_event, block: TimerBlockMeta) => timerController.start(block));
  ipcMain.handle('timer:pause', () => timerController.pause());
  ipcMain.handle('timer:resume', () => timerController.resume());
  ipcMain.handle('timer:stop', () => timerController.stop());
  ipcMain.handle('timer:mode', (_event, mode: TimerDisplayMode) => timerController.setDisplayMode(mode));
  ipcMain.handle('timer:sync-block', (_event, block: TimerBlockMeta) => timerController.syncActiveBlock(block));
}

app.whenReady().then(() => {
  nativeTheme.themeSource = 'dark';
  if (process.platform === 'darwin' && app.dock) {
    app.setActivationPolicy('regular');
    void app.dock.show().catch((error) => console.error('Doer could not show its Dock icon:', error));
  }
  installIpc();
  installMenu();
  mainWindow = createMainWindow();

  tray = new Tray(createTrayImage());
  syncTrayTimer(timerController.getSnapshot());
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
});

app.on('activate', () => showMain('track'));
app.on('before-quit', () => {
  quitting = true;
  if (trayTimerInterval) clearInterval(trayTimerInterval);
});
app.on('window-all-closed', () => undefined);
