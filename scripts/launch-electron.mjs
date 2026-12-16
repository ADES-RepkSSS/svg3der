#!/usr/bin/env node
/**
 * Launches the local Electron runtime with this project.
 *
 * Two DeepSeek Harness / Windows sandbox artifacts are handled here:
 *  - ELECTRON_RUN_AS_NODE is inherited by children of some terminals, which
 *    makes Electron start as plain Node and crash on `require('electron').app`.
 *  - A DSH workspace that was ever opened with a low-privilege mode can carry
 *    a Low integrity label. Chromium/Electron executables inherit that label
 *    and crash at V8 startup if launched from the workspace. We therefore
 *    stage a copy of the Electron runtime under LOCALAPPDATA and launch it
 *    from there. Source files and build output remain in the workspace.
 *
 * This script only touches the project and a cache directory under the user's
 * app-data folder. Set SVG3DER_USE_LOCAL_ELECTRON=1 to bypass staging on a
 * normal, unrestricted terminal.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let electronBinary;
try {
  electronBinary = require('electron');
} catch (error) {
  console.error('Electron is not installed. Run pnpm install first.');
  throw error;
}

if (typeof electronBinary !== 'string' || !fs.existsSync(electronBinary)) {
  console.error(
    'Electron binary is missing. The install script was not run (or the download failed).',
  );
  console.error('Run the install script inside node_modules/electron, for example:');
  console.error('  ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js');
  process.exit(1);
}

const electronDist = path.dirname(electronBinary);
let launchBinary = electronBinary;

if (
  process.platform === 'win32' &&
  process.env.SVG3DER_USE_LOCAL_ELECTRON !== '1'
) {
  const electronPackage = path.resolve(electronDist, '..');
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(electronPackage, 'package.json'), 'utf8'),
  );
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const stagedDir = path.join(
    localAppData,
    'svg3der-runtime',
    `electron-${packageJson.version}`,
  );
  const stagedBinary = path.join(stagedDir, path.basename(electronBinary));

  if (!fs.existsSync(stagedBinary)) {
    console.log(`Staging Electron ${packageJson.version} to ${stagedDir}`);
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.cpSync(electronDist, stagedDir, { recursive: true, force: true });
  }
  launchBinary = stagedBinary;
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(launchBinary, [root, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
});

child.on('error', (error) => {
  console.error('Failed to launch Electron:', error);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
