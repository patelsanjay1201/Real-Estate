// Draws a title card (intro or closing) for a narrated video as a 1440x900 PNG, in a real browser so
// every script (Hindi included) is shaped properly. Called by narrate.py:
//   node card.js out.png '{"kicker":"...","title":"...","subtitle":"...","foot":"..."}'
const { chromium } = require('playwright');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

(async () => {
  const [out, json] = process.argv.slice(2);
  const c = JSON.parse(json);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%}
    body{display:flex;flex-direction:column;justify-content:center;padding:0 120px;box-sizing:border-box;
      background:linear-gradient(135deg,#0f172a 0%,#1e3a5f 100%);color:#fff;
      font-family:"Noto Sans Devanagari","Kohinoor Devanagari","Devanagari Sangam MN","Mangal",system-ui,sans-serif}
    .kicker{font-size:30px;font-weight:600;letter-spacing:.04em;color:#93c5fd;margin-bottom:28px}
    .title{font-size:76px;font-weight:700;line-height:1.25}
    .subtitle{font-size:36px;font-weight:400;line-height:1.5;color:#cbd5e1;margin-top:28px;max-width:1100px}
    .foot{position:absolute;bottom:64px;left:120px;font-size:24px;color:#94a3b8}
    .bar{width:96px;height:6px;background:#3b82f6;border-radius:3px;margin:36px 0 0}
  </style></head><body>
    ${c.kicker ? `<div class="kicker">${esc(c.kicker)}</div>` : ''}
    <div class="title">${esc(c.title)}</div>
    <div class="bar"></div>
    ${c.subtitle ? `<div class="subtitle">${esc(c.subtitle)}</div>` : ''}
    ${c.foot ? `<div class="foot">${esc(c.foot)}</div>` : ''}
  </body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out });
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
