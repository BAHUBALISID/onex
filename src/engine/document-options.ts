export type OnexTarget = string | { x: number; y: number };

export type OnexWaitUntil =
  | 'load'
  | 'domcontentloaded'
  | 'networkidle'
  | 'networkidle0'
  | 'networkidle2'
  | 'commit';

export type PlaywrightWaitUntil = 'load' | 'domcontentloaded' | 'networkidle' | 'commit';

export function normalizeWaitUntil(
  waitUntil?: OnexWaitUntil | OnexWaitUntil[],
): PlaywrightWaitUntil {
  const list = Array.isArray(waitUntil) ? waitUntil : waitUntil ? [waitUntil] : [];
  if (list.length === 0) return 'load';
  if (list.includes('networkidle') || list.includes('networkidle0') || list.includes('networkidle2')) {
    return 'networkidle';
  }
  if (list.includes('load')) return 'load';
  if (list.includes('domcontentloaded')) return 'domcontentloaded';
  if (list.includes('commit')) return 'commit';
  return 'load';
}

export interface GotoOptions {
  waitUntil?: OnexWaitUntil | OnexWaitUntil[];
  timeout?: number;
  headers?: Record<string, string>;
}

export interface ClickOptions {
  button?: 'left' | 'right' | 'middle';
  clickCount?: number;
  delay?: number;
  timeout?: number;
}

export interface TypeOptions {
  delay?: number;
  timeout?: number;
}

export interface PressOptions {
  delay?: number;
}

export interface WaitSelectorOptions {
  state?: 'attached' | 'detached' | 'visible' | 'hidden';
  timeout?: number;
}

export interface WaitForFunctionOptions {
  polling?: number | 'raf';
  timeout?: number;
}

export interface ScreenshotOptions {
  fullPage?: boolean;
  type?: 'png' | 'jpeg';
  quality?: number;
  clip?: { x: number; y: number; width: number; height: number };
  omitBackground?: boolean;
}

export interface SetExtraHttpHeadersOptions {
  headers: Record<string, string>;
}

export interface SetViewportOptions {
  width: number;
  height: number;
  deviceScaleFactor?: number;
  isMobile?: boolean;
  hasTouch?: boolean;
  isLandscape?: boolean;
}

export interface ConsoleMessage {
  type: 'log' | 'debug' | 'info' | 'error' | 'warning' | 'dir' | 'dirxml' | 'table' | 'trace' | 'clear' | 'startGroup' | 'startGroupCollapsed' | 'endGroup' | 'assert' | 'profile' | 'profileEnd' | 'count' | 'timeEnd' | 'verbose';
  text: string;
  location?: { url: string; lineNumber?: number; columnNumber?: number };
}

export interface NetworkRequest {
  url: string;
  method: string;
  resourceType: string;
  status: number | null;
  failure: string | null;
}

export type KeyInput = string;
