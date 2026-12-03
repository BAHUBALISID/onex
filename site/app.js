const locData = [
  { name: 'Compliance + Signing + QR + E-Invoice (compliance/)', loc: 3238 },
  { name: 'Core Engine + Document + Pipeline (src/index.ts)', loc: 2097 },
  { name: 'PDF Parser + Writer + Signature Guard (pdf/)', loc: 1288 },
  { name: 'Inspection + Semantic Diff (inspect/)', loc: 1265 },
  { name: 'Unicode 16 + Legacy Indic (unicode/)', loc: 910 },
  { name: 'Tables + Invoice + GSTIN Extract (extract/)', loc: 845 },
  { name: 'Font Parser + Manager + Fallback (fonts/)', loc: 843 },
  { name: 'True Redaction + PII Engine (redact/)', loc: 815 },
  { name: 'Puppeteer Drop-In Adapter (puppeteer/)', loc: 784 },
  { name: 'MCP JSON-RPC 2.0 Server (mcp/)', loc: 713 },
  { name: 'CLI Surface (cli.ts)', loc: 636 },
  { name: 'Merge + Split + Watermark (merge/)', loc: 599 },
  { name: 'HTTP Microservice (server/)', loc: 533 },
  { name: 'SSRF + Path + Auth Security (security.ts)', loc: 360 },
  { name: 'PDF Optimizer Engine (optimize/)', loc: 270 },
  { name: 'Page Pool + Lazy Engine + Options (engine/)', loc: 235 },
  { name: 'Chromium Discovery + Doctor (doctor.ts)', loc: 208 },
];

const maxLoc = Math.max(...locData.map((d) => d.loc));
const chartEl = document.getElementById('loc-chart');
if (chartEl) {
  chartEl.innerHTML = locData
    .map((item) => {
      const pct = Math.max(4, Math.round((item.loc / maxLoc) * 100));
      return `<div class="loc-row">
        <span class="loc-label" title="${item.name}">${item.name}</span>
        <div class="loc-track"><div class="loc-fill" style="width:${pct}%"></div></div>
        <span class="loc-num">${item.loc.toLocaleString()}</span>
      </div>`;
    })
    .join('');
}

const searchInput = document.getElementById('doc-search');
const navLinks = Array.from(document.querySelectorAll('.nav-list a'));
const sections = Array.from(document.querySelectorAll('.main section[id]'));

if (searchInput) {
  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim().toLowerCase();
    for (const link of navLinks) {
      const targetId = link.getAttribute('href')?.replace('#', '') ?? '';
      const sec = targetId ? document.getElementById(targetId) : null;
      const textHit = !q || link.textContent.toLowerCase().includes(q) || (sec && sec.textContent.toLowerCase().includes(q));
      link.parentElement.style.display = textHit ? '' : 'none';
    }
  });
}

const sidebar = document.getElementById('sidebar');
const menuBtn = document.getElementById('menu-toggle');
if (menuBtn && sidebar) {
  menuBtn.addEventListener('click', () => sidebar.classList.toggle('open'));
  for (const link of navLinks) {
    link.addEventListener('click', () => sidebar.classList.remove('open'));
  }
}

if ('IntersectionObserver' in window && sections.length > 0) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const id = entry.target.getAttribute('id');
          for (const a of navLinks) {
            a.classList.toggle('active', a.getAttribute('href') === `#${id}`);
          }
        }
      }
    },
    { rootMargin: '-20% 0px -70% 0px' },
  );
  for (const sec of sections) observer.observe(sec);
}
