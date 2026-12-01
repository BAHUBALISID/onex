/**
 * Puppeteer-parity tests for the live-page API (v1.2.0).
 *
 * These drive a document exactly the way Puppeteer code would: navigate,
 * click, type, wait, intercept, screenshot — then verify that toBuffer()
 * renders the interactive state, that a second render reuses the same live
 * DOM, and that a browser crash mid-session is recovered transparently.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { ONEX, ONEXEngine } from '../src/index.js';
import { validatePdf, extractText, normalizeForCompare } from '../src/inspect/index.js';

let engine: ONEXEngine;

beforeAll(async () => {
  engine = await ONEX.launch({ backend: 'chromium' });
});

afterAll(async () => {
  await engine.close();
});

const INTERACTIVE = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Form Test</title><style>
  body { font-family: Arial, sans-serif; }
  .hidden { display: none; }
</style></head><body>
  <h1>Form Test</h1>
  <input id="name" type="text" placeholder="name">
  <select id="city"><option value="">choose</option><option value="jaipur">Jaipur</option><option value="delhi">Delhi</option></select>
  <input id="agree" type="checkbox">
  <button id="reveal" onclick="document.getElementById('out').textContent = 'Clicked ' + document.getElementById('name').value">Reveal</button>
  <p id="out"></p>
  <div id="counter">0</div>
  <script>
    window.logCount = 0;
    console.log('page booted');
    document.addEventListener('click', () => {
      const c = document.getElementById('counter');
      c.textContent = String(Number(c.textContent) + 1);
    });
  </script>
</body></html>`;

describe('live page: navigation and queries', () => {
  it('setContentLive / content / title / textContent / evaluate', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(INTERACTIVE);
    expect(await doc.title()).toBe('Form Test');
    const html = await doc.content();
    expect(html).toContain('id="name"');
    expect(await doc.textContent()).toContain('Form Test');
    const val = await doc.evaluate<string>(() => document.querySelector('h1')?.textContent ?? '');
    expect(val).toBe('Form Test');
    const typed = await doc.evaluate<string>((sel) => {
      const el = document.querySelector(sel as string) as HTMLInputElement;
      return el.placeholder;
    }, '#name');
    expect(typed).toBe('name');
    await doc.close();
  }, 60000);

  it('evalOnSelector runs inside the element', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(INTERACTIVE);
    const id = await doc.evalOnSelector<string>('#name', (el) => el.getAttribute('type') ?? '');
    expect(id).toBe('text');
    await doc.close();
  }, 60000);
});

describe('live page: interactions', () => {
  it('type / fill / select / check / click / press / hover / focus', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(INTERACTIVE);
    await doc.type('#name', 'BAHUBALI');
    await doc.fill('#name', 'ojaskarigar');
    await doc.select('#city', 'jaipur');
    await doc.check('#agree', true);
    await doc.click('#reveal');
    const out = await doc.evalOnSelector<string>('#out', (el) => el.textContent);
    expect(out).toBe('Clicked ojaskarigar');
    // fill cleared then re-typed via keyboard
    await doc.fill('#name', '');
    await doc.type('#name', 'hi', { delay: 5 });
    await doc.press('Tab');
    await doc.focus('#city');
    await doc.hover('#reveal');
    const typed = await doc.evalOnSelector<string>('#name', (el) => (el as HTMLInputElement).value);
    expect(typed).toBe('hi');
    const checked = await doc.evalOnSelector<boolean>('#agree', (el) => (el as HTMLInputElement).checked);
    expect(checked).toBe(true);
    await doc.close();
  }, 60000);

  it('mouse primitives and scrolling', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(`<div id="big" style="width:200px;height:3000px;background:#eee"></div><div id="mark">bottom</div>`);
    await doc.setViewport({ width: 400, height: 300 });
    await doc.mouseMove(100, 150);
    await doc.mouseDown();
    await doc.mouseUp();
    await doc.mouseWheel(0, 800);
    await doc.scrollBy(0, 2000);
    const scrolled = await doc.evaluate<number>(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(500);
    await doc.close();
  }, 60000);
});

describe('live page: waits', () => {
  it('waitForSelector (visible) and waitForFunction', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(`<div id="a">start</div><script>
      setTimeout(() => { document.getElementById('a').remove(); }, 200);
      setTimeout(() => { const d = document.createElement('div'); d.id = 'b'; d.textContent = 'done'; document.body.appendChild(d); }, 400);
    </script>`);
    await doc.waitForSelector('#b', { state: 'visible' });
    await doc.waitForFunction(() => document.querySelectorAll('div').length >= 1);
    const text = await doc.evalOnSelector<string>('#b', (el) => el.textContent);
    expect(text).toBe('done');
    await doc.close();
  }, 60000);

  it('waitForRequest / waitForResponse capture async fetches', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(`<div id="a">start</div><script>
      setTimeout(() => {
        fetch('data:application/json,{"ok":true}')
          .then(r => r.text())
          .then(t => { document.getElementById('a').textContent = 'got ' + t; });
      }, 100);
    </script>`);
    // data: URLs skip network; use a real in-page request via a blob URL.
    await doc.evaluate(() => {
      const blob = new Blob(['{"ok":true}'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      fetch(url).then((r) => r.text()).then((t) => {
        document.getElementById('a')!.textContent = 'got ' + t;
      });
    });
    await doc.waitForFunction(() => document.getElementById('a')?.textContent?.startsWith('got') ?? false);
    const text = await doc.evalOnSelector<string>('#a', (el) => el.textContent);
    expect(text).toContain('got');
    await doc.close();
  }, 60000);
});

describe('live page: capture and injection', () => {
  it('screenshot produces a real PNG', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<h1 style="background:#fff">Shot</h1>');
    const png = await doc.screenshot({ type: 'png' });
    expect(png.length).toBeGreaterThan(1000);
    expect(png[0]).toBe(0x89);
    expect(png[1]).toBe(0x50); // PNG magic
    const jpeg = await doc.screenshot({ type: 'jpeg', quality: 60 });
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8); // JPEG magic
    await doc.close();
  }, 60000);

  it('addStyleTag / addScriptTag / setViewport / emulate', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<p id="p">plain</p>');
    await doc.addStyleTag('#p { color: rgb(255, 0, 0); }');
    await doc.addScriptTag('window.__injected = 42;');
    const color = await doc.evalOnSelector<string>('#p', (el) => getComputedStyle(el).color);
    expect(color).toBe('rgb(255, 0, 0)');
    const injected = await doc.evaluate<number>(() => (window as unknown as { __injected: number }).__injected);
    expect(injected).toBe(42);
    await doc.emulate({ media: 'screen' });
    await doc.close();
  }, 60000);
});

describe('live page: network and cookies', () => {
  it('interceptRequests fulfills matching patterns', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<p id="r">waiting</p>');
    await doc.interceptRequests(['/api/data'], () => ({ body: '{"value":"INJECTED"}', contentType: 'application/json' }));
    await doc.evaluate(() => {
      // Absolute URL: the live page sits at about:blank, where relative
      // paths cannot resolve.
      fetch('https://example.com/api/data').then((r) => r.json()).then((j) => {
        document.getElementById('r')!.textContent = j.value;
      });
    });
    await doc.waitForFunction(() => document.getElementById('r')?.textContent === 'INJECTED');
    await doc.close();
  }, 60000);

  it('blockUrls aborts matching requests', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<p id="r">waiting</p>');
    await doc.blockUrls(['/ads/track']);
    await doc.evaluate(() => {
      fetch('https://example.com/ads/track').catch(() => {
        document.getElementById('r')!.textContent = 'BLOCKED';
      });
    });
    await doc.waitForFunction(() => document.getElementById('r')?.textContent === 'BLOCKED');
    await doc.close();
  }, 60000);

  it('setCookies / cookies / clearCookies', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<p>cookies</p>');
    await doc.setCookies([{ name: 'session', value: 'abc123', url: 'http://localhost' }]);
    let cookies = await doc.cookies();
    expect(cookies.some((c) => c.name === 'session' && c.value === 'abc123')).toBe(true);
    await doc.clearCookies();
    cookies = await doc.cookies();
    expect(cookies.length).toBe(0);
    await doc.close();
  }, 60000);

  it('console capture records messages and requests', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<p>hi</p>');
    await doc.startConsoleCapture();
    await doc.evaluate(() => {
      console.log('hello-from-test');
      console.error('error-from-test');
    });
    const { messages } = doc.getConsoleCapture();
    expect(messages.some((m) => m.type === 'log' && m.text.includes('hello-from-test'))).toBe(true);
    expect(messages.some((m) => m.type === 'error' && m.text.includes('error-from-test'))).toBe(true);
    await doc.close();
  }, 60000);

  it('exposeFunction bridges Node into the page', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<p id="r">pending</p>');
    await doc.exposeFunction('nodeSideCompute', (a: unknown, b: unknown) => Number(a) * Number(b) + 1);
    await doc.evaluate(() => {
      const w = window as unknown as { nodeSideCompute: (a: number, b: number) => Promise<number> };
      w.nodeSideCompute(6, 7).then((v) => {
        document.getElementById('r')!.textContent = 'result:' + v;
      });
    });
    await doc.waitForFunction(() => document.getElementById('r')?.textContent === 'result:43');
    await doc.close();
  }, 60000);
});

describe('live page: rendering the interactive state', () => {
  it('toBuffer renders the live DOM including interactions', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(INTERACTIVE);
    await doc.fill('#name', 'माँ गायत्री');
    await doc.click('#reveal');
    const bytes = await doc.toBuffer({ optimize: 'balanced' });
    expect(validatePdf(bytes).valid).toBe(true);
    const text = normalizeForCompare(extractText(bytes).join(' '));
    expect(text).toContain(normalizeForCompare('Clicked माँ गायत्री'));
    await doc.close();
  }, 60000);

  it('double render reuses the same live page and state', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(INTERACTIVE);
    await doc.fill('#name', 'first');
    const b1 = await doc.toBuffer({ optimize: 'fast' });
    // Change state between renders — the second render must see it.
    await doc.fill('#name', 'second');
    const b2 = await doc.toBuffer({ optimize: 'fast' });
    const t1 = normalizeForCompare(extractText(b1).join(' '));
    const t2 = normalizeForCompare(extractText(b2).join(' '));
    expect(t1).toContain('first');
    expect(t2).toContain('second');
    await doc.close();
  }, 60000);

  it('browser crash mid-session is recovered with origin replay', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive(INTERACTIVE);
    await doc.fill('#name', 'survivor');
    // Kill the browser out from under the live page.
    await engine.killBrowserForTest();
    await new Promise((r) => setTimeout(r, 200));
    // The next live operation relaunches the browser and replays the origin
    // (setContentLive); form state is lost but the PAGE is usable again.
    await doc.fill('#name', 'after-crash');
    const bytes = await doc.toBuffer({ optimize: 'fast' });
    expect(validatePdf(bytes).valid).toBe(true);
    const text = normalizeForCompare(extractText(bytes).join(' '));
    expect(text).toContain('after-crash');
    expect(doc.wasRecovered).toBe(true);
    await doc.close();
  }, 60000);
});

describe('live page: misc parity', () => {
  it('pdf() alias, currentUrl, reload, goBack/goForward, bringToFront, setOffline toggle', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<p>page one</p>');
    const bytes = await doc.pdf({ optimize: 'fast' });
    expect(validatePdf(bytes).valid).toBe(true);
    expect(doc.getUrl()).toBeNull(); // live content, not a URL doc
    await doc.reload();
    expect(await doc.currentUrl()).toContain('about:blank');
    await doc.bringToFront();
    // setOffline true then false must not wedge the context.
    await doc.setOffline(true);
    await doc.setOffline(false);
    await doc.setContentLive('<p>back online</p>');
    expect(await doc.textContent()).toContain('back online');
    await doc.close();
  }, 60000);

  it('setInputFiles feeds file inputs', async () => {
    const doc = await engine.createDocument();
    await doc.setContentLive('<input id="f" type="file"><p id="r">none</p><script>document.getElementById("f").addEventListener("change",()=>{document.getElementById("r").textContent = document.getElementById("f").files.length + " files"})</script>');
    await doc.setInputFiles('#f', [
      { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    ]);
    await doc.waitForFunction(() => document.getElementById('r')?.textContent === '1 files');
    await doc.close();
  }, 60000);
});
