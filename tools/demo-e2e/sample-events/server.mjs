// DEMO ONLY. Sample event sender and local Meta Graph stand-in for the Real Estate OS demo.
//
// Nothing here talks to WhatsApp, Meta, Google or ElevenLabs. It builds the same webhook payloads
// those services document, signs them the same way, and posts them to the local API, so the demo
// can show what happens inside the CRM. Every sample is labelled SAMPLE in its content.
//
//   node server.mjs            (reads META_APP_SECRET from ../../../apps/api/.env or the environment)
//   open http://localhost:4100
//
// The API must have META_GRAPH_URL=http://localhost:4100 so that Meta lead reads and WhatsApp
// replies come here instead of graph.facebook.com.
import { createServer } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const API = process.env.API_URL ?? 'http://localhost:4000/api/v1';
const PORT = Number(process.env.PORT ?? 4100);
function envFile(name) {
  if (process.env[name]) return process.env[name];
  for (const p of [process.env.API_ENV_FILE, fileURLToPath(new URL('../../../apps/api/.env', import.meta.url))].filter(Boolean)) {
    try {
      const m = readFileSync(p, 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm'));
      if (m) return m[1].trim().replace(/^"|"$/g, '');
    } catch {}
  }
  return undefined;
}
const APP_SECRET = envFile('META_APP_SECRET');
if (!APP_SECRET) console.warn('META_APP_SECRET not found: WhatsApp and Meta samples will be refused by the API');

const metaLeads = new Map(); // leadgen id -> lead body served to the API
const sentWhatsApp = []; // replies the app "sent"
const log = [];
let demoPageForm = '';
const nowSec = () => Math.floor(Date.now() / 1000);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const digits = (p) => String(p).replace(/\D/g, '');

async function post(path, raw, headers) {
  const res = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw });
  const text = await res.text();
  return { status: res.status, body: text.slice(0, 600) };
}
const hubSig = (raw) => `sha256=${createHmac('sha256', APP_SECRET ?? '').update(raw).digest('hex')}`;

const senders = {
  async whatsapp(f) {
    const body = {
      object: 'whatsapp_business_account',
      entry: [{ id: 'SAMPLE-WABA', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: digits(f.display || '15550000000'), phone_number_id: f.phoneNumberId },
        contacts: [{ profile: { name: f.name }, wa_id: digits(f.from) }],
        messages: [{ from: digits(f.from), id: `wamid.SAMPLE.${randomUUID()}`, timestamp: String(nowSec()), type: 'text', text: { body: f.text } }],
      } }] }],
    };
    const raw = JSON.stringify(body);
    return post('/ingest/whatsapp', raw, { 'x-hub-signature-256': hubSig(raw) });
  },
  async voice(f) {
    const collected = {};
    for (const line of String(f.collected || '').split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) collected[line.slice(0, i).trim()] = { data_collection_id: line.slice(0, i).trim(), value: line.slice(i + 1).trim(), rationale: 'Said on the call' };
    }
    const transcript = String(f.transcript || '').split('\n').filter(Boolean).map((l, i) => {
      const [who, ...rest] = l.split(':');
      return { role: /agent/i.test(who) ? 'agent' : 'user', message: rest.join(':').trim(), time_in_call_secs: i * 12 };
    });
    const body = {
      type: 'post_call_transcription',
      event_timestamp: nowSec(),
      data: {
        agent_id: f.agentId,
        conversation_id: `conv_SAMPLE_${randomUUID()}`,
        status: 'done',
        transcript,
        metadata: {
          start_time_unix_secs: nowSec() - Number(f.duration || 180),
          call_duration_secs: Number(f.duration || 180),
          cost: 0,
          phone_call: { type: 'exotel', direction: f.direction || 'inbound', phone_number_id: 'pn_SAMPLE', agent_number: '+918000000000', external_number: f.phone, stream_sid: 's', call_sid: 'c', call_result: f.result || 'answered' },
        },
        analysis: { call_successful: 'success', transcript_summary: f.summary, evaluation_criteria_results: {}, data_collection_results: collected },
        conversation_initiation_client_data: { dynamic_variables: {} },
      },
    };
    const raw = JSON.stringify(body);
    const t = nowSec();
    return post('/ingest/voice/elevenlabs', raw, { 'elevenlabs-signature': `t=${t},v0=${createHmac('sha256', f.secret).update(`${t}.${raw}`).digest('hex')}` });
  },
  async google(f) {
    const cols = { FULL_NAME: f.name, PHONE_NUMBER: f.phone, EMAIL: f.email, CITY: f.city };
    if (f.question) cols['budget'] = f.question;
    const body = {
      lead_id: `SAMPLE-${randomUUID()}`, api_version: '1.0', form_id: 40000000001, campaign_id: Number(f.campaignId || 20000000001),
      adgroup_id: 30000000001, creative_id: 50000000001, gcl_id: 'SAMPLE-gclid', google_key: f.key, is_test: false,
      user_column_data: Object.entries(cols).filter(([, v]) => v).map(([column_id, string_value]) => ({ column_id, string_value })),
    };
    return post('/ingest/google-lead-forms', JSON.stringify(body), {});
  },
  async meta(f) {
    const leadgenId = String(Date.now()) + String(Math.floor(Math.random() * 1000));
    metaLeads.set(leadgenId, {
      id: leadgenId, created_time: new Date().toISOString().replace('Z', '+0000'), ad_id: '6000001', form_id: f.formId || '7000001',
      field_data: Object.entries({ full_name: f.name, phone_number: f.phone, email: f.email, city: f.city, 'what_is_your_budget?': f.question })
        .filter(([, v]) => v).map(([name, v]) => ({ name, values: [v] })),
    });
    const body = { object: 'page', entry: [{ id: f.pageId, time: nowSec(), changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, page_id: f.pageId, form_id: f.formId || '7000001', adgroup_id: '6000001', ad_id: '6000001', created_time: nowSec() } }] }] };
    const raw = JSON.stringify(body);
    return post('/ingest/meta-lead-ads', raw, { 'x-hub-signature-256': hubSig(raw) });
  },
};

const field = (n, label, v = '', type = 'text') =>
  type === 'area'
    ? `<label>${label}<textarea name="${n}" rows="4">${esc(v)}</textarea></label>`
    : `<label>${label}<input name="${n}" value="${esc(v)}"></label>`;
const card = (kind, title, note, fields) =>
  `<form method="post" action="/send/${kind}" id="${kind}"><h2>${title}</h2><p class="note">${note}</p>${fields.join('')}<button type="submit">Send sample ${title}</button></form>`;

function page(result) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>SAMPLE event sender (demo only)</title><style>
  body{font:14px system-ui;margin:0;background:#fff8e6;color:#222}header{background:#b45309;color:#fff;padding:14px 24px}
  header h1{margin:0;font-size:20px}main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;padding:16px 24px}
  form{background:#fff;border:2px dashed #d97706;border-radius:10px;padding:14px}h2{margin:0 0 4px;font-size:16px}.note{color:#555;margin:0 0 8px}
  label{display:block;margin:6px 0;font-weight:600}input,textarea{display:block;width:100%;box-sizing:border-box;padding:6px;font:inherit;font-weight:400}
  button{margin-top:8px;background:#b45309;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-weight:600;cursor:pointer}
  .result{margin:16px 24px 0;padding:12px;border-radius:8px;background:#fff;border:2px solid ${result?.ok ? '#16a34a' : '#dc2626'}}
  pre{white-space:pre-wrap;margin:4px 0 0}</style></head><body>
  <header><h1>SAMPLE event sender — demo only, not live data</h1><div>Sends the same webhook a real service would send, to the local app. Nothing reaches WhatsApp, Meta, Google or ElevenLabs.</div></header>
  ${result ? `<div class="result" role="status"><b>${esc(result.title)}</b> — the app answered HTTP ${result.status}<pre>${esc(result.body)}</pre></div>` : ''}
  <main>
  ${card('whatsapp', 'WhatsApp message', 'As if a customer sent a WhatsApp message to your business number.', [field('phoneNumberId', 'Business phone number id (from the lead source)'), field('from', 'Customer WhatsApp number', '+91 98200 41122'), field('name', 'Customer profile name', 'Priya Nair'), field('text', 'Message', 'Hi, I saw your ad for Skyline Residency. Is a 3BHK on a higher floor available? Budget around 1.6 Cr.', 'area')])}
  ${card('voice', 'AI voice agent call', 'As if the ElevenLabs agent finished a call and posted its record.', [field('agentId', 'Agent id (from the lead source)'), field('secret', 'Webhook secret (from the lead source)'), field('phone', 'Caller number', '+91 98450 77310'), field('direction', 'Direction (inbound or outbound)', 'inbound'), field('duration', 'Duration in seconds', '214'), field('summary', 'Call summary (written by the agent)', 'SAMPLE: Caller Arjun Rao wants a 2BHK in Skyline Residency for his family, budget about 1.1 crore, home loan pre-approved. Prefers possession by 2028 and asked for a site visit this Saturday morning.', 'area'), field('collected', 'Collected data (one per line, name=value)', 'customer_name=Arjun Rao\nrequirements=2BHK in Skyline Residency, budget about 1.1 crore, home loan pre-approved, possession by 2028\nintent=Buy for own use; wants a site visit this Saturday morning\nfollow_up=Call back to confirm a Saturday 11 AM site visit\nnext_action=Schedule site visit\nescalate=no', 'area'), field('transcript', 'Transcript (Agent: / Caller: per line)', 'Agent: Namaste, Skyline Developers. How can I help you today?\nCaller: Hi, I am looking for a 2BHK in Skyline Residency.\nAgent: Sure. What budget do you have in mind?\nCaller: Around 1.1 crore. My home loan is pre-approved.\nAgent: Would you like to visit the site?\nCaller: Yes, this Saturday morning works.', 'area')])}
  ${card('google', 'Google Ads lead form', 'As if Google Ads posted a lead from a lead form extension.', [field('key', 'Webhook key (from the lead source)'), field('name', 'Full name', 'Rohan Desai'), field('phone', 'Phone', '+91 99870 22451'), field('email', 'Email', 'rohan.desai@example.com'), field('city', 'City', 'Pune'), field('question', 'Budget answer', '80 lakh to 1 crore'), field('campaignId', 'Campaign id', '20000000001')])}
  ${card('meta', 'Meta (Facebook/Instagram) lead ad', 'As if Meta notified a new lead; the app then reads it from this stand-in.', [field('pageId', 'Facebook Page id (from the lead source)'), field('name', 'Full name', 'Sneha Kulkarni'), field('phone', 'Phone', '+91 97300 18842'), field('email', 'Email', 'sneha.k@example.com'), field('city', 'City', 'Pune'), field('question', 'Budget answer', '1 to 1.25 crore'), field('formId', 'Form id', '7000001')])}
  </main>
  <section style="padding:0 24px 24px"><h2>WhatsApp replies the app sent (kept here, not delivered)</h2>${sentWhatsApp.length ? `<ul>${sentWhatsApp.map((m) => `<li>to +${esc(m.to)}: ${esc(m.text)}</li>`).join('')}</ul>` : '<p>None yet.</p>'}</section>
  </body></html>`;
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let raw = '';
  for await (const c of req) raw += String(c);
  const json = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  // ---- Meta Graph stand-in (what the API calls) ----
  let m;
  if ((m = /^\/v\d+\.\d+\/(\d+)\/subscribed_apps$/.exec(url.pathname)) && req.method === 'POST') return json(200, { success: true });
  if ((m = /^\/v\d+\.\d+\/([^/]+)\/messages$/.exec(url.pathname)) && req.method === 'POST') {
    const b = JSON.parse(raw || '{}');
    sentWhatsApp.push({ to: b.to, text: b.text?.body });
    console.log(`[SAMPLE] WhatsApp reply kept locally (not delivered) to +${b.to}: ${b.text?.body}`);
    return json(200, { messaging_product: 'whatsapp', contacts: [{ input: b.to, wa_id: b.to }], messages: [{ id: `wamid.SAMPLEOUT.${randomUUID()}` }] });
  }
  if ((m = /^\/v\d+\.\d+\/(\d+)$/.exec(url.pathname)) && req.method === 'GET') {
    const lead = metaLeads.get(m[1]);
    return lead ? json(200, lead) : json(400, { error: { message: 'Unsupported get request.', type: 'GraphMethodException', code: 100 } });
  }
  // ---- Sample sender page ----
  if (req.method === 'POST' && (m = /^\/send\/(\w+)$/.exec(url.pathname)) && senders[m[1]]) {
    const f = Object.fromEntries(new URLSearchParams(raw));
    let r;
    try { r = await senders[m[1]](f); } catch (e) { r = { status: 0, body: String(e) }; }
    log.push({ kind: m[1], ...r });
    console.log(`[SAMPLE] ${m[1]} -> HTTP ${r.status} ${r.body}`);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(page({ title: `Sample ${m[1]} sent`, status: r.status, body: r.body, ok: r.status >= 200 && r.status < 300 }));
  }
  // ---- Sample landing page: shows the website form snippet copied from the app ----
  if (url.pathname === '/demo-page' && req.method === 'POST') { demoPageForm = raw; return json(200, { saved: true }); }
  if (url.pathname === '/demo-page' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Skyline Residency, Baner (sample landing page)</title><style>
    body{margin:0;font:16px system-ui;color:#1e293b}.hero{background:linear-gradient(120deg,#0f172a,#1d4ed8);color:#fff;padding:48px 64px}
    .hero h1{margin:0 0 8px;font-size:38px}.tag{display:inline-block;background:#f59e0b;color:#111;font-weight:700;font-size:12px;padding:3px 8px;border-radius:4px;margin-bottom:12px}
    .wrap{display:grid;grid-template-columns:1.3fr 1fr;gap:40px;padding:40px 64px}ul{line-height:1.9}
    form{background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:20px}form label{display:block;margin:10px 0;font-weight:600}
    form input:not([type=checkbox]),form textarea{display:block;width:100%;box-sizing:border-box;padding:8px;margin-top:4px;font:inherit}
    form button{background:#1d4ed8;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:700;font-size:16px;cursor:pointer}</style></head><body>
    <div class="hero"><span class="tag">SAMPLE LANDING PAGE FOR THE DEMO</span><h1>Skyline Residency, Baner</h1><div>2 and 3 BHK homes from ₹86 lakh · RERA P52100054321 · Possession Dec 2028</div></div>
    <div class="wrap"><div><h2>Why Skyline Residency</h2><ul><li>12-storey towers with East and North-East facing homes</li><li>Clubhouse, pool and kids' play area</li><li>10 minutes to Hinjewadi IT Park</li></ul>
    <p style="color:#64748b">The form on the right is the snippet copied from the app's Lead sources page, pasted as is.</p></div>
    <div><h2>Request a call back</h2>${demoPageForm || '<p>No form pasted yet.</p>'}</div></div></body></html>`);
  }
  if (url.pathname === '/' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page()); }
  json(404, { error: { message: 'Unknown path', code: 803 } });
}).listen(PORT, '127.0.0.1', () => console.log(`SAMPLE event sender on http://localhost:${PORT}`));
