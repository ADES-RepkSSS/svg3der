/// <reference types="vite/client" />

import type { DesktopBridge } from '../shared/ipc';

declare global {
  interface Window {
    svg3der?: DesktopBridge;
  }
}

export {};
