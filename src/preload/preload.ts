import { contextBridge, ipcRenderer } from 'electron';
import type { Appearance, ColorTheme, DoerBridge, Mode, TimerBlockMeta, TimerDisplayMode, TimerSnapshot } from '../shared/types';

const bridge: DoerBridge = {
  timer: {
    getSnapshot: () => ipcRenderer.invoke('timer:get') as Promise<TimerSnapshot>,
    start: (block: TimerBlockMeta) => ipcRenderer.invoke('timer:start', block) as Promise<TimerSnapshot>,
    pause: () => ipcRenderer.invoke('timer:pause') as Promise<TimerSnapshot>,
    resume: () => ipcRenderer.invoke('timer:resume') as Promise<TimerSnapshot>,
    stop: () => ipcRenderer.invoke('timer:stop') as Promise<TimerSnapshot>,
    setDisplayMode: (mode: TimerDisplayMode) => ipcRenderer.invoke('timer:mode', mode) as Promise<TimerSnapshot>,
    syncActiveBlock: (block: TimerBlockMeta) => ipcRenderer.invoke('timer:sync-block', block) as Promise<TimerSnapshot>,
    subscribe: (listener: (snapshot: TimerSnapshot) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: TimerSnapshot) => listener(snapshot);
      ipcRenderer.on('timer:snapshot', handler);
      return () => ipcRenderer.removeListener('timer:snapshot', handler);
    },
  },
  app: {
    setAppearance: (appearance: Appearance, colorTheme: ColorTheme) => ipcRenderer.invoke('app:set-appearance', appearance, colorTheme) as Promise<void>,
    onNavigate: (listener: (mode: Mode) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, mode: Mode) => listener(mode);
      ipcRenderer.on('app:navigate', handler);
      return () => ipcRenderer.removeListener('app:navigate', handler);
    },
  },
};

contextBridge.exposeInMainWorld('doer', bridge);
