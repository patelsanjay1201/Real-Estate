// Shared helpers for the recorded demo flows. Each flow runs in a real browser against the running
// app, shows a caption bar describing the step, and is saved as a video.
//
//   BASE_URL=http://localhost:3000 HEADED=1 SLOWMO=300 CAPTION_SCALE=1.5 node flows/01-setup.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SAMPLE = process.env.SAMPLE_URL ?? 'http://localhost:4100';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const API = process.env.API_URL ?? 'http://localhost:4000/api/v1';
const OUT = process.env.OUT_DIR ?? path.join(__dirname, 'out');
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Skyline@Demo2026';
const STATE = path.join(OUT, 'state.json');
fs.mkdirSync(path.join(OUT, 'videos'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'issues'), { recursive: true });

const USERS = {
  owner: { email: 'owner@skyline.demo', name: 'Sanjay Patel', role: 'Org Owner' },
  admin: { email: 'neha.admin@skyline.demo', name: 'Neha Sharma', role: 'Org Admin' },
  head: { email: 'vikram.head@skyline.demo', name: 'Vikram Mehta', role: 'Sales Head' },
  manager: { email: 'anjali.manager@skyline.demo', name: 'Anjali Iyer', role: 'Sales Manager' },
  rahul: { email: 'rahul.sales@skyline.demo', name: 'Rahul Verma', role: 'Sales Executive' },
  pooja: { email: 'pooja.sales@skyline.demo', name: 'Pooja Singh', role: 'Sales Executive' },
  presales: { email: 'karan.presales@skyline.demo', name: 'Karan Joshi', role: 'Presales' },
  marketing: { email: 'meera.marketing@skyline.demo', name: 'Meera Kapoor', role: 'Marketing Manager' },
  crm: { email: 'suresh.crm@skyline.demo', name: 'Suresh Patil', role: 'CRM Executive' },
  finance: { email: 'divya.finance@skyline.demo', name: 'Divya Rao', role: 'Finance' },
};

const state = {
  load() { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } },
  get(k) { return this.load()[k]; },
  set(k, v) { const s = this.load(); s[k] = v; fs.writeFileSync(STATE, JSON.stringify(s, null, 2)); },
};

// The caption text lives in Node (captionText) and each page asks for it, so the right caption
// comes back after a visit to another site (the sample landing page) instead of an old one.
const CAPTION_SCRIPT = () => {
  let text = '';
  const draw = () => {
    let el = document.getElementById('__demo_caption');
    if (!text) { el?.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.id = '__demo_caption';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483647;max-width:80vw;' +
        'background:rgba(15,23,42,.92);color:#fff;font:600 17px/1.35 system-ui,sans-serif;padding:10px 18px;border-radius:10px;' +
        'box-shadow:0 6px 24px rgba(0,0,0,.3);pointer-events:none;text-align:center';
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = text;
  };
  const refresh = async () => { try { text = await window.__demoCaptionText(); } catch { /* page closing */ } draw(); };
  window.__demoCaption = (t) => { text = t; draw(); };
  document.addEventListener('DOMContentLoaded', refresh);
  setInterval(refresh, 400);
};

const issues = [];
let current = null;
let shot = 0;
let captionText = '';

// CAPTION_LANG=hi shows the captions in Hindi: the flow's lines in voiceover/lines/hi/<flow>.json
// (the same sentences the voice-over says), with spelled-out terms written back as on screen
// (voiceover/lines/hi/caption-words.json, e.g. "सी आर एम" -> "CRM"). captions.json keeps the
// English caption, which is what the voice-over looks lines up by.
const CAPTION_LANG = process.env.CAPTION_LANG ?? 'en';
function shownCaption(flowName, text) {
  if (CAPTION_LANG === 'en') return text;
  const dir = path.join(__dirname, 'voiceover', 'lines', CAPTION_LANG);
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return {}; } };
  const line = read(`${flowName}.json`)[text];
  if (!line) { console.log(`  ! no ${CAPTION_LANG} caption for: ${text}`); return text; }
  let out = line;
  for (const [spoken, written] of Object.entries(read('caption-words.json'))) out = out.split(spoken).join(written);
  return out;
}

async function start(flowName) {
  const browser = await chromium.launch({ headless: !process.env.HEADED, slowMo: Number(process.env.SLOWMO ?? 120) });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: path.join(OUT, 'videos', '.tmp'), size: { width: 1440, height: 900 } },
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    acceptDownloads: true,
  });
  captionText = '';
  await context.exposeBinding('__demoCaptionText', () => captionText);
  await context.addInitScript(CAPTION_SCRIPT);
  context.setDefaultTimeout(Number(process.env.STEP_TIMEOUT ?? 15000));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 500) errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
  // Caption times (seconds from the start of the video), saved next to the video for the voice-over.
  const run = { browser, context, page, flowName, errors, t0: Date.now(), captions: [] };
  current = run;
  shot = 0;
  return run;
}

async function caption(page, text, holdMs = 1600) {
  console.log(`  • ${text}`);
  captionText = shownCaption(current?.flowName, text);
  await page.evaluate((t) => window.__demoCaption?.(t), captionText).catch(() => {});
  current?.captions.push({ t: (Date.now() - current.t0) / 1000, text });
  await page.waitForTimeout(holdMs * Number(process.env.CAPTION_SCALE ?? 1));
  if (process.env.STEP_SHOTS && current) {
    fs.mkdirSync(path.join(OUT, 'steps'), { recursive: true });
    const name = `${current.flowName}-${String(++shot).padStart(2, '0')}.png`;
    await page.screenshot({ path: path.join(OUT, 'steps', name), fullPage: true }).catch(() => {});
  }
}

async function finish(run) {
  const { page, context, browser, flowName } = run;
  await caption(page, 'End of this flow', 1200);
  const video = page.video();
  await context.close();
  if (video) {
    const p = await video.path();
    const dest = path.join(OUT, 'videos', `${flowName}.webm`);
    fs.renameSync(p, dest);
    fs.writeFileSync(dest.replace(/\.webm$/, '.captions.json'), JSON.stringify(run.captions, null, 2));
    console.log(`video: ${dest}`);
  }
  await browser.close();
  if (run.errors.length) console.log(`server or page errors seen:\n  ${run.errors.join('\n  ')}`);
  if (issues.length) fs.appendFileSync(path.join(OUT, 'issues.jsonl'), issues.map((i) => JSON.stringify(i)).join('\n') + '\n');
}

/** Records an issue or gap seen during a flow, with a screenshot. */
async function issue(run, { severity, title, detail, step }) {
  const file = `${run.flowName}-${issues.length + 1}.png`;
  await run.page.screenshot({ path: path.join(OUT, 'issues', file) }).catch(() => {});
  issues.push({ flow: run.flowName, severity, title, detail, step, screenshot: `issues/${file}`, at: new Date().toISOString() });
  console.log(`  ! [${severity}] ${title}`);
}

async function login(page, who, { org } = {}) {
  const u = USERS[who];
  await page.goto(`${BASE}/login`);
  await caption(page, `Sign in as ${u.name} (${u.role})`, 900);
  await page.getByLabel(/email/i).fill(u.email);
  await page.getByLabel(/password/i).fill(PASSWORD);
  const since = Date.now();
  await page.getByRole('button', { name: /sign in/i }).click();
  // A member who uses two-step sign-in (flow 11 turns it on for Finance) gets a code by email.
  const ask = page.getByRole('button', { name: /Email me a code/ });
  await Promise.race([
    page.waitForURL((url) => !url.pathname.startsWith('/login')).catch(() => {}),
    ask.waitFor().catch(() => {}),
  ]);
  if (new URL(page.url()).pathname.startsWith('/login') && (await ask.isVisible())) {
    await ask.click();
    const code = await mailpitLatest(u.email, (m) =>
      new Date(m.Date).getTime() >= since - 1000 ? (/(\d{6}) is your Real Estate OS code/.exec(m.Subject)?.[1] ?? null) : null);
    if (!code) throw new Error(`No sign-in code email for ${u.email}`);
    await page.getByLabel('Authentication code').fill(code);
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function logout(page) {
  await page.getByRole('button', { name: /sign out/i }).click();
  await page.waitForURL(/\/login/);
}

async function nav(page, linkName) {
  await page.getByRole('navigation').getByRole('link', { name: linkName, exact: true }).first().click();
  await page.waitForLoadState('networkidle').catch(() => {});
}

/** Opens a lead from the Leads list by name (the newest match) and waits for its page. */
async function openLead(page, name) {
  await page.goto(`${BASE}/leads`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.getByPlaceholder('Name, phone or email').fill(name);
  await page.waitForTimeout(800);
  const link = page.getByRole('link', { name: new RegExp(name) }).first();
  // The list shows open leads by default; a won or lost lead needs "All".
  if (!(await shows(link, 2500))) {
    await page.locator('#status').selectOption('all');
    await page.waitForTimeout(800);
  }
  await link.click();
  await page.waitForURL(/\/leads\/[0-9a-f-]{36}/);
  await page.waitForLoadState('networkidle').catch(() => {});
  return page.url();
}

/** Waits up to ms for a locator to be visible; false if it never shows. */
async function shows(locator, ms = 6000) {
  try { await locator.first().waitFor({ state: 'visible', timeout: ms }); return true; } catch { return false; }
}

/** Signs in through the API (for flows that need a token to look something up). */
async function apiToken(who) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: USERS[who].email, password: PASSWORD }) });
  return (await r.json()).accessToken;
}
async function apiGet(token, p) {
  const r = await fetch(API + p, { headers: { authorization: `Bearer ${token}` } });
  return r.json();
}

async function mailpitLatest(to, match) {
  for (let i = 0; i < 30; i++) {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json();
    for (const m of list.messages ?? []) {
      const msg = await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json();
      const found = match(msg);
      if (found) return found;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

module.exports = { openLead, shows, BASE, SAMPLE, MAILPIT, API, USERS, PASSWORD, state, start, caption, finish, issue, login, logout, nav, apiToken, apiGet, mailpitLatest };
