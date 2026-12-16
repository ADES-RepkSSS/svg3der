import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, screen } from 'electron';
import type {
  MenuItemConstructorOptions,
  MessageBoxOptions,
  OpenDialogOptions,
  SaveDialogOptions,
} from 'electron';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { MenuAction } from '../shared/ipc';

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

function sendToRenderer(channel: string, ...args: unknown[]): void {
  const target = mainWindow;
  if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return;
  target.webContents.send(channel, ...args);
}

function sendMenuAction(action: MenuAction): void {
  sendToRenderer('menu:action', action);
}

/**
 * Custom menu items only display keyboard shortcuts: the renderer owns key
 * handling, so native accelerator registration must stay disabled to avoid
 * double-firing (and to keep text-entry shortcuts working inside the editor).
 */
function actionMenuItem(
  label: string,
  action: MenuAction,
  accelerator?: string,
): MenuItemConstructorOptions {
  return {
    label,
    ...(accelerator ? { accelerator, registerAccelerator: false } : {}),
    click: () => sendMenuAction(action),
  };
}

async function showAboutDialog(): Promise<void> {
  const options: MessageBoxOptions = {
    type: 'info',
    title: '关于 SVG3DER',
    message: [
      'SVG3DER — Magic Circle Editor',
      `应用名称：${app.getName()}`,
      `版本：${app.getVersion()}`,
      `Electron：${process.versions.electron}`,
      `Chrome：${process.versions.chrome}`,
      `Node.js：${process.versions.node}`,
      `平台：${process.platform} ${process.arch}`,
    ].join('\n'),
    buttons: ['确定'],
    defaultId: 0,
    noLink: true,
  };
  try {
    const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    if (owner) {
      await dialog.showMessageBox(owner, options);
    } else {
      await dialog.showMessageBox(options);
    }
  } catch (error) {
    console.warn('ABOUT_DIALOG_FAILED', error);
  }
}

function buildMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    {
      label: '文件',
      submenu: [
        actionMenuItem('新建', 'file:new', 'Ctrl+N'),
        actionMenuItem('打开…', 'file:open', 'Ctrl+O'),
        actionMenuItem('保存', 'file:save', 'Ctrl+S'),
        actionMenuItem('另存为…', 'file:saveAs', 'Ctrl+Shift+S'),
        { type: 'separator' },
        { label: '退出', click: () => app.quit() },
      ],
    },
    {
      label: '编辑',
      submenu: [
        actionMenuItem('撤销', 'edit:undo', 'Ctrl+Z'),
        actionMenuItem('重做', 'edit:redo', 'Ctrl+Y'),
        { type: 'separator' },
        actionMenuItem('复制', 'edit:copy', 'Ctrl+C'),
        actionMenuItem('粘贴', 'edit:paste', 'Ctrl+V'),
        actionMenuItem('删除', 'edit:delete', 'Delete'),
        { type: 'separator' },
        actionMenuItem('复制整面内容', 'edit:copy-plane', 'Ctrl+Shift+C'),
        actionMenuItem('粘贴整面内容到当前平面', 'edit:paste-plane', 'Ctrl+Shift+V'),
        actionMenuItem('将整面复制为新平面', 'edit:copy-plane-as-new'),
      ],
    },
    {
      label: '平面',
      submenu: [
        actionMenuItem('复制当前平面为新平面', 'plane:duplicate'),
        actionMenuItem('新建平行平面', 'plane:new-parallel'),
        actionMenuItem('由辅助线建平面', 'plane:from-hinge'),
        actionMenuItem('由交线与点建平面', 'plane:from-line-point'),
      ],
    },
    {
      label: '视图',
      submenu: [
        actionMenuItem('2D 平面', 'view:2d'),
        actionMenuItem('3D 场景', 'view:3d'),
        actionMenuItem('3D 预览', 'view:toggle-preview'),
        actionMenuItem('脚本/日志', 'view:toggle-script'),
        actionMenuItem('命令记录', 'view:toggle-commands'),
        actionMenuItem('时间轴', 'view:toggle-timeline'),
        actionMenuItem('全屏预览', 'view:fullscreen-preview', 'F11'),
        { type: 'separator' },
        actionMenuItem('归中', 'view:recenter'),
        actionMenuItem('重置视图', 'view:reset'),
      ],
    },
    {
      label: '帮助',
      submenu: [
        actionMenuItem('命令帮助', 'help:commands'),
        {
          label: '关于',
          click: () => {
            void showAboutDialog();
          },
        },
      ],
    },
  ];
}

function installApplicationMenu(): void {
  const menu = Menu.buildFromTemplate(buildMenuTemplate());
  Menu.setApplicationMenu(menu);
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1560,
    height: 980,
    minWidth: 1080,
    minHeight: 700,
    useContentSize: true,
    backgroundColor: '#000000',
    title: 'SVG3DER — Magic Circle Editor',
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

  mainWindow.on('enter-full-screen', () => {
    sendToRenderer('window:fullscreen-changed', true);
  });
  mainWindow.on('leave-full-screen', () => {
    sendToRenderer('window:fullscreen-changed', false);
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

ipcMain.handle('window:set-fullscreen', (_event, flag: unknown): boolean => {
  const target = mainWindow;
  if (!target || target.isDestroyed()) return false;
  const fullscreen = Boolean(flag);
  target.setFullScreen(fullscreen);
  return target.isFullScreen();
});

ipcMain.handle('clipboard:write-text', (_event, text: string): void => {
  clipboard.writeText(typeof text === 'string' ? text : String(text ?? ''));
});

ipcMain.handle('clipboard:read-text', (): string => clipboard.readText());

app.whenReady().then(async () => {
  await createWindow();
  installApplicationMenu();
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
