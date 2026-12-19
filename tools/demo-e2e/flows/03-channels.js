// Flow 3: Channels that need a live account (WhatsApp, AI voice agent, Google Ads, Meta lead ads).
// The sources are set up in the app exactly as for the real services; the events come from the
// SAMPLE event sender, which posts the same signed webhooks those services send.
const L = require('../lib');

const WA_ID = '109876543210';
const AGENT = 'agent_sample_skyline';
const AGENT_SECRET = 'wsec_sample_0123456789abcdef';
const PAGE_ID = '1029384756';

async function newSource(page, kind, name, fill) {
  await L.nav(page, 'Lead sources');
  await page.getByRole('button', { name: 'New source' }).click();
  await page.getByRole('radio', { name: kind }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Project (optional)').selectOption({ label: 'Skyline Residency' });
  if (fill) await fill();
  await page.getByRole('button', { name: 'Create source' }).click();
  await page.waitForURL(/\/lead-sources\/[0-9a-f-]{36}/).catch(() => {});
  await page.waitForLoadState('networkidle');
}

async function sendSample(page, formId, values, label) {
  await page.goto(L.SAMPLE);
  const form = page.locator(`form#${formId}`);
  await form.scrollIntoViewIfNeeded();
  for (const [name, v] of Object.entries(values)) await form.locator(`[name="${name}"]`).fill(v);
  await L.caption(page, label, 2200);
  await form.getByRole('button').click();
  await page.waitForLoadState('networkidle');
  await L.caption(page, 'The app accepted the signed webhook', 1800);
}

(async () => {
  const run = await L.start('03-whatsapp-voice-google-meta');
  const { page } = run;
  try {
    await L.login(page, 'admin');
    await L.caption(page, 'Connect the paid channels. For the demo, events come from a clearly labelled SAMPLE sender', 2600);

    await newSource(page, 'WhatsApp number', 'Skyline WhatsApp (SAMPLE number)', async () => {
      await page.getByLabel('Phone number id').fill(WA_ID);
      await page.getByLabel('Number customers see (optional)').fill('+91 80000 12345');
      await page.getByLabel('Access token').fill('sample-token-not-a-real-whatsapp-token');
    });
    await L.caption(page, 'WhatsApp number connected: messages arrive by webhook, replies go out through the Cloud API');

    await newSource(page, 'AI voice agent', 'Skyline voice agent (SAMPLE agent)', async () => {
      await page.getByLabel('ElevenLabs agent id').fill(AGENT);
      await page.getByLabel('Webhook secret').fill(AGENT_SECRET);
    });
    await L.caption(page, 'AI voice agent connected: every finished call is posted back as a structured record');

    await newSource(page, 'Google Ads lead form', 'Google Ads: Skyline lead form (SAMPLE)', async () => {
      await page.getByLabel('Campaign (optional)').fill('Google Search Dec');
    });
    const googleKey = (await page.getByLabel('Key', { exact: true }).innerText()).trim();
    await L.caption(page, 'Google Ads: paste this webhook URL and key into the lead form in Google Ads');

    await newSource(page, 'Meta lead ads', 'Meta: Skyline Facebook and Instagram ads (SAMPLE page)', async () => {
      await page.getByLabel('Facebook Page id').fill(PAGE_ID);
      await page.getByLabel('Page access token').fill('sample-page-token-not-real-0123456789');
      await page.getByLabel('Campaign (optional)').fill('Meta Diwali carousel');
    });
    await L.caption(page, 'Meta lead ads connected to the Facebook Page');

    // Events
    await sendSample(page, 'whatsapp', { phoneNumberId: WA_ID }, 'SAMPLE: Priya messages the WhatsApp number about a 3 BHK');
    await sendSample(page, 'voice', { agentId: AGENT, secret: AGENT_SECRET }, 'SAMPLE: the AI voice agent finishes a call with Arjun');
    await sendSample(page, 'google', { key: googleKey }, 'SAMPLE: Rohan fills the lead form on a Google ad');
    await sendSample(page, 'meta', { pageId: PAGE_ID }, 'SAMPLE: Sneha fills an Instagram lead form');
    await page.waitForTimeout(4000); // Meta leads are read by a background job

    await page.goto(`${L.BASE}/leads`);
    await page.waitForLoadState('networkidle');
    await L.caption(page, 'All four arrive as leads, tagged by source and shared out by the assignment rule', 2600);

    await page.getByRole('link', { name: /Priya Nair/ }).first().click();
    await page.waitForLoadState('networkidle');
    L.state.set('leadPriya', page.url());
    await page.locator('#wa-reply').waitFor();
    await page.locator('#wa-reply').scrollIntoViewIfNeeded();
    await L.caption(page, 'WhatsApp conversation on the lead, with delivery status');
    await page.locator('#wa-reply').fill('Hello Priya, thank you for writing to Skyline. Yes, 3 BHKs on floors 5 and 6 are available. Can I call you this evening?');
    await page.getByRole('button', { name: 'Send on WhatsApp' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Reply sent (the SAMPLE stand-in keeps it; nothing goes to WhatsApp)');

    await page.goto(`${L.BASE}/leads`);
    await page.getByRole('link', { name: /Arjun Rao/ }).first().click().catch(async () => {
      await L.issue(run, { severity: 'Medium', title: 'Voice agent lead not named from the call', step: 'Voice agent call', detail: 'The caller gave their name to the agent, but the lead was not found by that name.' });
      await page.getByRole('link', { name: /Caller/ }).first().click();
    });
    await page.waitForLoadState('networkidle');
    L.state.set('leadArjun', page.url());
    await page.getByRole('heading', { name: 'Voice agent calls' }).waitFor();
    await page.waitForTimeout(800);
    await page.getByRole('heading', { name: 'Voice agent calls' }).scrollIntoViewIfNeeded();
    await L.caption(page, 'Voice agent call record: summary, requirements, intent, next action (AI-written parts marked as suggestions)', 3000);
    await page.mouse.wheel(0, 500);
    await L.caption(page, 'Full transcript kept on the lead', 1800);

    await page.goto(`${L.BASE}/leads`);
    await page.getByRole('link', { name: /Sneha Kulkarni/ }).first().click();
    await page.waitForLoadState('networkidle');
    await L.caption(page, 'Meta lead: form answers kept, Page, form and ad ids in the attribution', 2400);

    await page.goto(`${L.BASE}/leads`);
    await page.getByRole('link', { name: /Rohan Desai/ }).first().click();
    await page.waitForLoadState('networkidle');
    await L.caption(page, 'Google lead: campaign, ad group and click id kept for reporting', 2400);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
