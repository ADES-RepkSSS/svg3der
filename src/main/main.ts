import { app, BrowserWindow, dialog, ipcMain, screen } from 'electron';
import type { OpenDialogOptions, SaveDialogOptions } from 'electron';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const argv = process.argv.slice(1);
const isCapacity = argv.includes('--capacity');
const isSamples = argv.includes('--samples');
const isInteraction = argv.includes('--interaction');
const isBenchmark = argv.includes('--benchmark') || isCapacity || isSamples || isInteraction;
const isStill = argv.includes('--still');
const frameLimitDisabled = isBenchmark ? !argv.includes('--capped') : argv.includes('--uncapped');

function argValue(prefix: string): string | undefined {
  const arg = argv.find((item) => item.startsWith(prefix));
  return arg?.slice(prefix.length);
}

const screenshotPath = argValue('--screenshot=');
const screenshotDelay = Number(argValue('--screenshot-delay=') ?? '2400');
const benchmarkTimeoutMs = Number(argValue('--benchmark-timeout=') ?? '300000');
const shouldFullscreen = argv.includes('--fullscreen');
const requestedScene = argValue('--scene=');

// On hybrid laptops make sure Chromium prefers the discrete GPU.
app.commandLine.appendSwitch('force_high_performance_gpu');
if (frameLimitDisabled) {
  // The benchmark compares unconstrained render/submission throughput, not
  // whether the current display can present 60 unique frames per second.
  app.commandLine.appendSwitch('disable-frame-rate-limit');
  app.commandLine.appendSwitch('disable-gpu-vsync');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}

let mainWindow: BrowserWindow | null = null;

function appRoot(): string {
  return app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '../..');
}

function rendererIndexPath(): string {
  return path.join(appRoot(), 'dist', 'renderer', 'index.html');
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1560,
    height: 980,
    minWidth: 1080,
    minHeight: 700,
    useContentSize: true,
    backgroundColor: '#000000',
    title: 'SVG3DER — Magic Circle Lab',
    fullscreen: shouldFullscreen,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    if (isBenchmark) {
      mainWindow?.focus();
    }
  });

  if (isBenchmark) {
    mainWindow.webContents.on('console-message', (...args: unknown[]) => {
      const first = args[0] as { message?: string; level?: string } | undefined;
      const message =
        first?.message ?? (typeof args[2] === 'string' ? (args[2] as string) : '');
      if (message) {
        const level = first?.level ?? (typeof args[1] === 'string' ? (args[1] as string) : 'log');
        console.log(`[renderer:${level}] ${message}`);
      }
    });
  }

  const query: Record<string, string> = {};
  if (isBenchmark) query.benchmark = '1';
  if (isCapacity) query.capacity = '1';
  if (isSamples) query.samples = '1';
  if (isInteraction) query.interaction = '1';
  if (isStill) query.still = '1';
  if (frameLimitDisabled) query.uncapped = '1';
  if (requestedScene) query.scene = requestedScene;

  await mainWindow.loadFile(rendererIndexPath(), { query });

  if (screenshotPath) {
    setTimeout(async () => {
      try {
        const image = await mainWindow!.webContents.capturePage();
        const target = path.resolve(appRoot(), screenshotPath);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, image.toPNG());
        console.log(`SCREENSHOT ${target}`);
      } catch (error) {
        console.error('SCREENSHOT_FAILED', error);
        process.exitCode = 1;
      } finally {
        app.quit();
      }
    }, screenshotDelay);
  }
}

ipcMain.handle('benchmark:save', async (_event, payload: string) => {
  const parsed = JSON.parse(payload) as unknown;
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('Benchmark payload must be a JSON object.');
  }
  const directory = path.join(appRoot(), 'benchmark-results');
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, `benchmark-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await fs.writeFile(file, JSON.stringify(parsed, null, 2), 'utf8');
  console.log(`BENCHMARK_SAVED ${file}`);
  return { path: file };
});

ipcMain.handle('project:save', async (_event, payload: string, filePath?: string) => {
  const parsed = JSON.parse(payload) as unknown;
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('Project payload must be a JSON object.');
  }
  let targetPath = typeof filePath === 'string' && filePath.length > 0 ? filePath : undefined;
  if (!targetPath) {
    const owner = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const saveOptions: SaveDialogOptions = {
      title: '保存 SVG3DER 工程',
      defaultPath: path.join(app.getPath('documents'), 'svg3der-project.svg3der.json'),
      filters: [
        { name: 'SVG3DER 工程', extensions: ['json'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    };
    const result = owner
      ? await dialog.showSaveDialog(owner, saveOptions)
      : await dialog.showSaveDialog(saveOptions);
    if (result.canceled || !result.filePath) return null;
    targetPath = result.filePath;
  }
  await fs.writeFile(targetPath, JSON.stringify(parsed, null, 2), 'utf8');
  console.log(`PROJECT_SAVED ${targetPath}`);
  return { path: targetPath };
});

ipcMain.handle('project:open', async () => {
  const owner = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
  const openOptions: OpenDialogOptions = {
    title: '打开 SVG3DER 工程',
    properties: ['openFile'],
    filters: [
      { name: 'SVG3DER 工程', extensions: ['json'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  };
  const result = owner
    ? await dialog.showOpenDialog(owner, openOptions)
    : await dialog.showOpenDialog(openOptions);
  if (result.canceled || result.filePaths.length === 0) return null;
  const selected = result.filePaths[0];
  const data = await fs.readFile(selected, 'utf8');
  return { path: selected, data };
});

ipcMain.handle('app:info', async () => {
  const display = screen.getPrimaryDisplay();
  type RawGpuDevice = {
    active?: boolean;
    deviceString?: string;
    vendorId?: number;
    deviceId?: number;
    driverVersion?: string;
  };
  let gpuDevices: { name: string; active: boolean; vendorId: number; deviceId: number; driverVersion: string }[] = [];
  try {
    const gpuInfo = (await app.getGPUInfo('complete')) as unknown as { gpuDevice?: RawGpuDevice[] };
    gpuDevices = (gpuInfo.gpuDevice ?? [])
      .filter((device) => typeof device.deviceString === 'string' && device.deviceString.length > 0)
      .map((device) => ({
        name: device.deviceString!,
        active: device.active === true,
        vendorId: device.vendorId ?? 0,
        deviceId: device.deviceId ?? 0,
        driverVersion: device.driverVersion ?? '',
      }));
  } catch (error) {
    console.warn('GPU_INFO_FAILED', error);
  }
  return {
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
    primaryDisplay: {
      width: display.size.width,
      height: display.size.height,
      scaleFactor: display.scaleFactor,
      refreshRate: display.displayFrequency,
    },
    gpuDevices,
    activeGpu: gpuDevices.find((device) => device.active)?.name ?? null,
  };
});

ipcMain.on('app:quit', () => {
  app.quit();
});

app.whenReady().then(async () => {
  await createWindow();
  if (isBenchmark) {
    setTimeout(() => {
      console.error('BENCHMARK_TIMEOUT');
      app.exit(2);
    }, benchmarkTimeoutMs).unref();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
