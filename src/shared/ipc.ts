export interface GpuDeviceInfo {
  name: string;
  active: boolean;
  vendorId: number;
  deviceId: number;
  driverVersion: string;
}

export interface AppInfo {
  appVersion: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  primaryDisplay: {
    width: number;
    height: number;
    scaleFactor: number;
    refreshRate: number;
  };
  gpuDevices: GpuDeviceInfo[];
  activeGpu: string | null;
}

export interface SaveResult {
  path: string;
}

export interface ProjectOpenResult {
  path: string;
  data: string;
}

/** Every action that the native application menu can send to the renderer. */
export const MENU_ACTIONS = [
  'file:new',
  'file:open',
  'file:save',
  'file:saveAs',
  'edit:undo',
  'edit:redo',
  'edit:copy',
  'edit:paste',
  'edit:delete',
  'edit:copy-plane',
  'edit:paste-plane',
  'edit:copy-plane-as-new',
  'plane:duplicate',
  'plane:new-parallel',
  'plane:from-hinge',
  'plane:from-line-point',
  'view:2d',
  'view:3d',
  'view:toggle-preview',
  'view:toggle-script',
  'view:toggle-commands',
  'view:toggle-timeline',
  'view:fullscreen-preview',
  'view:recenter',
  'view:reset',
  'help:commands',
] as const;

export type MenuAction = (typeof MENU_ACTIONS)[number];

export interface DesktopBridge {
  saveBenchmark(payload: string): Promise<SaveResult>;
  saveProject(payload: string, filePath?: string): Promise<SaveResult | null>;
  openProject(): Promise<ProjectOpenResult | null>;
  getAppInfo(): Promise<AppInfo>;
  quit(): void;
  /** Enter or leave native window fullscreen; resolves to the applied state. */
  setFullscreen(fullscreen: boolean): Promise<boolean>;
  /** Subscribe to native menu clicks; returns an unsubscribe function. */
  onMenuAction(listener: (action: MenuAction) => void): () => void;
  /** Subscribe to native fullscreen transitions; returns an unsubscribe function. */
  onFullscreenChange(listener: (fullscreen: boolean) => void): () => void;
  writeClipboardText(text: string): Promise<void>;
  readClipboardText(): Promise<string>;
}
