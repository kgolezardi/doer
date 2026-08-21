import { contextBridge, ipcRenderer } from 'electron';
import { APP_CHANNELS } from '../shared/api';
import type { AppCommand, AppCommandResult, AppEvent, AppState, DoerBridge } from '../shared/api';

const bridge: DoerBridge = {
  bootstrap: () => ipcRenderer.invoke(APP_CHANNELS.bootstrap) as Promise<AppState>,
  dispatch: <C extends AppCommand>(command: C) => ipcRenderer.invoke(APP_CHANNELS.dispatch, command) as Promise<AppCommandResult<C>>,
  subscribe: (listener: (event: AppEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, event: AppEvent) => listener(event);
    ipcRenderer.on(APP_CHANNELS.event, handler);
    return () => ipcRenderer.removeListener(APP_CHANNELS.event, handler);
  },
  importBackup: () => ipcRenderer.invoke(APP_CHANNELS.importBackup),
  exportBackup: () => ipcRenderer.invoke(APP_CHANNELS.exportBackup),
};

contextBridge.exposeInMainWorld('doer', bridge);
