// Flow 9: Workflow builder and audit. Neha builds "when a new lead arrives, give the owner a
// brochure task, add a note and email the manager", switches it on, a SAMPLE WhatsApp lead
// triggers it, and the run, the task and the audit trail are shown.
const L = require('../lib');

(async () => {
  const run = await L.start('09-workflow-builder-and-audit');
  const { page } = run;
  try {
    await L.login(page, 'admin');
    await L.nav(page, 'Workflows');
    await L.caption(page, 'Workflows: "when this happens, do that" automations without code');
    await page.getByRole('button', { name: 'New workflow' }).click().catch(() => page.getByRole('link', { name: 'New workflow' }).click());
    await page.waitForLoadState('networkidle');
    await page.locator('#wf-name').fill('New lead: brochure task and manager email');
    await page.locator('#wf-trigger').selectOption('lead.created');
    await page.locator('#wf-description').fill('Every new lead gets a brochure task for its owner; the sales manager is told by email.').catch(() => {});
    await page.getByRole('button', { name: 'Create a task' }).click();
    await page.locator('[id$="-title"]').last().fill('Send the Skyline brochure and price sheet to {lead_name}');
    await page.getByRole('button', { name: 'Add a note to the lead' }).click();
    await page.locator('textarea[id$="-note"], input[id$="-note"]').last().fill('Workflow: brochure task created for {lead_name}');
    await page.getByRole('button', { name: 'Send an email to a team member' }).click();
    const sendTo = page.getByLabel('Send to').last();
    const opt = await sendTo.locator('option', { hasText: 'Anjali' }).first().getAttribute('value').catch(() => null);
    if (opt) await sendTo.selectOption(opt);
    await page.locator('[id$="-subject"]').last().fill('New lead: {lead_name}');
    await page.locator('[id$="-message"]').last().fill('{lead_name} just came in. Owner: {owner_name}. Please check the first call happens on time.');
    await L.caption(page, 'Three steps: a task, a note and an email, with placeholders filled from the lead', 2600);
    await page.getByRole('button', { name: 'Save as draft' }).click();
    await page.waitForTimeout(1500);
    const err = page.locator('main [role="alert"]');
    if (await L.shows(err, 1500) && (await err.first().innerText()).trim()) await L.issue(run, { severity: 'Medium', title: 'Workflow could not be saved', step: 'Workflow builder save', detail: await err.first().innerText() });
    await page.getByRole('button', { name: 'Switch on' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Switched on');
    const wfUrl = page.url();

    await page.goto(L.SAMPLE);
    const form = page.locator('form#whatsapp');
    await form.locator('[name="phoneNumberId"]').fill('109876543210');
    await form.locator('[name="from"]').fill('+91 99231 66780');
    await form.locator('[name="name"]').fill('Harsh Bhatia');
    await form.locator('[name="text"]').fill('Hello, please share 2 BHK prices for Skyline Residency.');
    await L.caption(page, 'SAMPLE: a new customer writes on WhatsApp');
    await form.getByRole('button').click();
    await page.waitForTimeout(5000);

    await page.goto(wfUrl);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Refresh' }).click().catch(() => {});
    await page.mouse.wheel(0, 900);
    await L.caption(page, 'The run, step by step in plain words; failed runs retry and can be tried again', 2600);

    await L.openLead(page, 'Harsh Bhatia');
    await L.caption(page, 'On the lead: the workflow\'s task and note, marked as Workflow entries', 2600);
    await page.mouse.wheel(0, 1200);
    await L.caption(page, 'Timeline', 1600);

    await L.nav(page, 'Audit log');
    await L.caption(page, 'Audit log: every sensitive change from the whole demo, who and when', 2600);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
