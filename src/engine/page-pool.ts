import type { Browser, BrowserContext, Page } from 'playwright-core';

export interface LivePage {
  page: Page;
  context: BrowserContext;
  epoch: number;
  origin: {
    kind: 'url';
    url: string;
    waitUntil?: string;
  } | {
    kind: 'html';
    html: string;
  } | null;
}

export interface AcquireResult {
  live: LivePage;
  recovered: boolean;
}

export interface PagePoolHost {
  readonly epoch: number;
  ensureBrowser(): Promise<void>;
  newDocumentContext(): Promise<BrowserContext>;
}

export class PagePool {
  private pages = new Map<object, LivePage>();

  constructor(private readonly host: PagePoolHost) {}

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
      }
    }
    this.pages.set(key, live);
    return { live, recovered };
  }

  peek(key: object): LivePage | null {
    const live = this.pages.get(key);
    return live ?? null;
  }

  setOrigin(key: object, origin: LivePage['origin']): void {
    const live = this.pages.get(key);
    if (live) live.origin = origin;
  }

  async release(key: object): Promise<void> {
    const live = this.pages.get(key);
    if (!live) return;
    this.pages.delete(key);
    try {
      await live.page.close();
    } catch {
    }
    try {
      await live.context.close();
    } catch {
    }
  }

  async releaseAll(): Promise<void> {
    const keys = [...this.pages.keys()];
    for (const k of keys) await this.release(k);
  }
}
