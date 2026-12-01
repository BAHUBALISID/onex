/**
 * ONEX — Puppeteer-parity options for ONEXDocument.
 *
 * These mirror the Puppeteer/Playwright option surfaces users already know,
 * so migrating `page.goto()`, `page.click()`, … code to ONEX is mechanical.
 */
/** Where to click / dispatch an event. */
export type OnexTarget = string | {
    x: number;
    y: number;
};
export interface GotoOptions {
    /** Lifecycle event to wait for. Default 'load'. */
    waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
    /** Maximum navigation time in ms. */
    timeout?: number;
    /** Extra HTTP headers sent with the navigation request. */
    headers?: Record<string, string>;
}
export interface ClickOptions {
    /** 'left' | 'right' | 'middle'. Default 'left'. */
    button?: 'left' | 'right' | 'middle';
    /** Click count (2 = double click). Default 1. */
    clickCount?: number;
    /** Delay between mousedown and mouseup in ms. */
    delay?: number;
    timeout?: number;
}
export interface TypeOptions {
    /** Delay between keystrokes in ms. Default 0. */
    delay?: number;
    timeout?: number;
}
export interface PressOptions {
    delay?: number;
}
export interface WaitSelectorOptions {
    /** Wait for the element to be visible (default) or hidden. */
    state?: 'attached' | 'detached' | 'visible' | 'hidden';
    timeout?: number;
}
export interface WaitForFunctionOptions {
    /** Polling interval in ms; default is requestAnimationFrame. */
    polling?: number | 'raf';
    timeout?: number;
}
export interface ScreenshotOptions {
    /** Capture the full scrollable page instead of the viewport. */
    fullPage?: boolean;
    /** 'png' (default) or 'jpeg'. */
    type?: 'png' | 'jpeg';
    /** JPEG quality 0–100 (jpeg only). */
    quality?: number;
    /** Clip to a rectangle (CSS px). */
    clip?: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
    /** Hide the white background (png only). */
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
/** One console message captured on the live page. */
export interface ConsoleMessage {
    type: 'log' | 'debug' | 'info' | 'error' | 'warning' | 'dir' | 'dirxml' | 'table' | 'trace' | 'clear' | 'startGroup' | 'startGroupCollapsed' | 'endGroup' | 'assert' | 'profile' | 'profileEnd' | 'count' | 'timeEnd' | 'verbose';
    text: string;
    location?: {
        url: string;
        lineNumber?: number;
        columnNumber?: number;
    };
}
/** One network request captured on the live page. */
export interface NetworkRequest {
    url: string;
    method: string;
    resourceType: string;
    /** Response status when the request finished; null when aborted/failed. */
    status: number | null;
    /** Failure text for aborted/failed requests. */
    failure: string | null;
}
/** A keypress spec: 'a', 'Enter', 'Control+A', 'ArrowDown', 'Tab'… */
export type KeyInput = string;
//# sourceMappingURL=document-options.d.ts.map