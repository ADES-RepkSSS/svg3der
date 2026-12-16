import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '../shared/ipc';

const bridge: DesktopBridge = {
  saveBenchmark: (payload: string) => ipcRenderer.invoke('benchmark:save', payload),
  saveProject: (payload: string, filePath?: string) =>
    ipcRenderer.invoke('project:save', payload, filePath),
  openProject: () => ipcRenderer.invoke('project:open'),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  quit: () => ipcRenderer.send('app:quit'),
};

contextBridge.exposeInMainWorld('svg3der', bridge);
