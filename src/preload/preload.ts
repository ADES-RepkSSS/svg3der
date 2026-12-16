import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { DesktopBridge, MenuAction } from '../shared/ipc';

const bridge: DesktopBridge = {
  saveBenchmark: (payload: string) => ipcRenderer.invoke('benchmark:save', payload),
  saveProject: (payload: string, filePath?: string) =>
    ipcRenderer.invoke('project:save', payload, filePath),
  openProject: () => ipcRenderer.invoke('project:open'),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  quit: () => ipcRenderer.send('app:quit'),
  setFullscreen: (fullscreen: boolean) =>
    ipcRenderer.invoke('window:set-fullscreen', fullscreen),
  onMenuAction: (listener: (action: MenuAction) => void) => {
    const handler = (_event: IpcRendererEvent, action: MenuAction): void => {
      listener(action);
    };
    ipcRenderer.on('menu:action', handler);
    return () => {
      ipcRenderer.removeListener('menu:action', handler);
    };
  },
  onFullscreenChange: (listener: (fullscreen: boolean) => void) => {
    const handler = (_event: IpcRendererEvent, fullscreen: boolean): void => {
      listener(fullscreen);
    };
    ipcRenderer.on('window:fullscreen-changed', handler);
    return () => {
      ipcRenderer.removeListener('window:fullscreen-changed', handler);
    };
  },
  writeClipboardText: (text: string) => ipcRenderer.invoke('clipboard:write-text', text),
  readClipboardText: () => ipcRenderer.invoke('clipboard:read-text'),
};

contextBridge.exposeInMainWorld('svg3der', bridge);
