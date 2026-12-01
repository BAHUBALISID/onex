/**
 * ONEX — page pool: persistent, interactive live pages.
 *
 * Puppeteer's core model is a *live* page you drive (goto, click, type…)
 * before calling page.pdf(). ONEX 1.2 adopts that model on top of the same
 * crash-resilient warm browser used for one-shot renders:
 *
 *   - every ONEXDocument owns one persistent Page in a dedicated context
 *   - the page survives across toBuffer()/screenshot() calls (double render
 *     of the same DOM keeps state; new goto replaces it)
 *   - if the browser dies mid-session, the next operation detects it via
 *     the engine epoch, relaunches, and replays the document's origin
 *     (URL navigation or setContent) before continuing — transparently
 *   - pages are closed when the document closes, or after engine.close()
 *
 * Contexts are per-document (cookies/storage isolation) exactly like the
 * one-shot path.
 */
import type { Browser, BrowserContext, Page } from 'playwright-core';

/** A live page bound to one document, with crash-recovery bookkeeping. */
export interface LivePage {
  page: Page;
  context: BrowserContext;
  /** Engine epoch at creation; mismatch means the browser died meanwhile. */
  epoch: number;
  /** Origin replay: how to rebuild this page after a browser relaunch. */
  origin: {
    kind: 'url';
    url: string;
    /** Navigation options recorded from the last goto(). */
    waitUntil?: string;
  } | {
    kind: 'html';
    html: string;
  } | null;
}

/** Result of acquiring a live page: either an existing one or a fresh one. */
export interface AcquireResult {
  live: LivePage;
  /** True when the page was recovered (relaunched + origin replayed). */
  recovered: boolean;
}

/** Provider contract so the pool stays decoupled from ONEXEngine. */
export interface PagePoolHost {
  /** Monotonic counter incremented on every browser (re)launch. */
  readonly epoch: number;
  ensureBrowser(): Promise<void>;
  newDocumentContext(): Promise<BrowserContext>;
}

export class PagePool {
  private pages = new Map<object, LivePage>();

  constructor(private readonly host: PagePoolHost) {}

  /**
   * Get (or create) the live page for a document key. When the browser has
   * been relaunched since the page was created, the page is recreated and
   * its origin (last URL or HTML) replayed so the session continues.
   */
  async acquire(key: object): Promise<AcquireResult> {
    await this.host.ensureBrowser();
    const existing = this.pages.get(key);
    if (existing && existing.epoch === this.host.epoch) {
      return { live: existing, recovered: false };
    }
    const recovered = existing !== undefined;
    const context = await this.host.newDocumentContext();
    const page = await context.newPage();
    const live: LivePage = { page, context, epoch: this.host.epoch, origin: existing?.origin ?? null };
    // Replay the origin after a crash: navigation/state is lost otherwise.
    if (recovered && live.origin) {
      try {
        if (live.origin.kind === 'url') {
          await page.goto(live.origin.url, {
            waitUntil: (live.origin.waitUntil as 'load' | undefined) ?? 'load',
          });
        } else {
          await page.setContent(live.origin.html, { waitUntil: 'load' });
        }
      } catch {
        // Replay is best-effort; the caller's next explicit navigation
        // becomes the source of truth.
      }
    }
    this.pages.set(key, live);
    return { live, recovered };
  }

  /**
   * Look up the live page for a document without creating one.
   * Returns null when the document has no page yet.
   */
  peek(key: object): LivePage | null {
    const live = this.pages.get(key);
    return live ?? null;
  }

  /** Remember the origin for crash replay. */
  setOrigin(key: object, origin: LivePage['origin']): void {
    const live = this.pages.get(key);
    if (live) live.origin = origin;
  }

  /** Drop and close a document's page (document close). */
  async release(key: object): Promise<void> {
    const live = this.pages.get(key);
    if (!live) return;
    this.pages.delete(key);
    try {
      await live.page.close();
    } catch {
      // page already gone
    }
    try {
      await live.context.close();
    } catch {
      // context already gone
    }
  }

  /** Close every pooled page (engine close). */
  async releaseAll(): Promise<void> {
    const keys = [...this.pages.keys()];
    for (const k of keys) await this.release(k);
  }
}
