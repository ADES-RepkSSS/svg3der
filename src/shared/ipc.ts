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

export interface DesktopBridge {
  saveBenchmark(payload: string): Promise<SaveResult>;
  saveProject(payload: string, filePath?: string): Promise<SaveResult | null>;
  openProject(): Promise<ProjectOpenResult | null>;
  getAppInfo(): Promise<AppInfo>;
  quit(): void;
}
