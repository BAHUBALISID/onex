class PagePool {
  constructor(host) {
    this.host = host;
  }
  pages = /* @__PURE__ */ new Map();
  /**
   * Get (or create) the live page for a document key. When the browser has
   * been relaunched since the page was created, the page is recreated and
   * its origin (last URL or HTML) replayed so the session continues.
   */
  async acquire(key) {
    await this.host.ensureBrowser();
    const existing = this.pages.get(key);
    if (existing && existing.epoch === this.host.epoch) {
      return { live: existing, recovered: false };
    }
    const recovered = existing !== void 0;
    const context = await this.host.newDocumentContext();
    const page = await context.newPage();
    const live = { page, context, epoch: this.host.epoch, origin: existing?.origin ?? null };
    if (recovered && live.origin) {
      try {
        if (live.origin.kind === "url") {
          await page.goto(live.origin.url, {
            waitUntil: live.origin.waitUntil ?? "load"
          });
        } else {
          await page.setContent(live.origin.html, { waitUntil: "load" });
        }
      } catch {
      }
    }
    this.pages.set(key, live);
    return { live, recovered };
  }
  /**
   * Look up the live page for a document without creating one.
   * Returns null when the document has no page yet.
   */
  peek(key) {
    const live = this.pages.get(key);
    return live ?? null;
  }
  /** Remember the origin for crash replay. */
  setOrigin(key, origin) {
    const live = this.pages.get(key);
    if (live) live.origin = origin;
  }
  /** Drop and close a document's page (document close). */
  async release(key) {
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
  /** Close every pooled page (engine close). */
  async releaseAll() {
    const keys = [...this.pages.keys()];
    for (const k of keys) await this.release(k);
  }
}
export {
  PagePool
};
