// Flow 2: Lead capture. Assignment rule, a website form on a landing page, CSV import of portal
// leads, a walk-in entered by hand, and a repeat inquiry that joins the existing lead.
const L = require('../lib');

(async () => {
  const run = await L.start('02-lead-capture-and-assignment');
  const { page } = run;
  try {
    await L.login(page, 'admin');

    // Assignment rule
    await L.nav(page, 'Lead assignment');
    await L.caption(page, 'Lead assignment: decide who gets leads that arrive without an owner');
    await page.getByRole('button', { name: 'New rule' }).click();
    await page.getByLabel('Name').fill('Skyline Residency: take turns');
    await page.getByLabel('Project').selectOption({ label: 'Skyline Residency' });
    await page.getByRole('radio', { name: /take turns/i }).first().check();
    for (const who of ['Rahul Verma', 'Pooja Singh']) {
      const opt = await page.locator('#r-add option', { hasText: who }).first().getAttribute('value');
      await page.locator('#r-add').selectOption(opt);
      await page.getByRole('button', { name: 'Add', exact: true }).click();
    }
    await L.caption(page, 'New Skyline leads alternate between Rahul and Pooja');
    await page.getByRole('button', { name: 'Add rule' }).click();
    await page.waitForTimeout(1000);
    await page.mouse.wheel(0, 700);
    await L.caption(page, 'Response SLA: first call within 30 working minutes, then escalate');
    await page.mouse.wheel(0, -2000);

    // Website form source
    await L.nav(page, 'Lead sources');
    await L.caption(page, 'Lead sources: every channel that sends leads in automatically');
    await page.getByRole('button', { name: 'New source' }).click();
    await page.getByRole('radio', { name: 'Website form' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Skyline Residency landing page');
    await page.getByLabel('Project (optional)').selectOption({ label: 'Skyline Residency' });
    await page.getByLabel('Campaign (optional)').fill('Diwali launch');
    await page.getByLabel('Websites allowed to send leads (optional)').fill(L.SAMPLE);
    await page.getByRole('button', { name: /^(Create|Save|Add)/ }).first().click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'The app issues a key and a ready-to-paste form for the website');
    const snippet = await page.locator('pre, code').filter({ hasText: 'reos-lead-form' }).first().innerText();
    await fetch(`${L.SAMPLE}/demo-page`, { method: 'POST', body: snippet });
    L.state.set('webFormSourceUrl', page.url());

    // The landing page
    await page.goto(`${L.SAMPLE}/demo-page?utm_source=google&utm_medium=cpc&utm_campaign=diwali_launch`);
    await L.caption(page, 'A sample landing page with that form pasted in, opened from a Google ad');
    await page.getByLabel('Name', { exact: true }).fill('Amit Kulkarni');
    await page.getByLabel('Phone', { exact: true }).fill('98220 11345');
    await page.getByLabel('Email', { exact: true }).fill('amit.kulkarni@example.com');
    await page.getByLabel('What are you looking for?').fill('3 BHK on a higher floor, budget 1.25 Cr, need possession by 2029');
    await page.getByLabel(/I agree to be contacted/).check();
    await page.getByRole('button', { name: 'Request a call back' }).click();
    await page.getByText('Thank you').waitFor();
    await L.caption(page, 'The visitor sees a thank-you message; the lead is already in the CRM');

    await page.goto(L.state.get('webFormSourceUrl'));
    await page.waitForLoadState('networkidle');
    await page.getByText('Amit Kulkarni').first().scrollIntoViewIfNeeded().catch(() => {});
    await L.caption(page, 'Every submission is logged with its result');

    await L.nav(page, 'Leads');
    await page.getByRole('link', { name: /Amit Kulkarni/ }).first().click();
    await page.waitForLoadState('networkidle');
    L.state.set('leadAmit', page.url());
    await L.caption(page, 'Lead detail: source, campaign and UTM tags kept, owner chosen by the rule, first-call deadline running', 2600);
    await page.mouse.wheel(0, 900);
    await L.caption(page, 'Timeline: how the lead arrived and who it was given to');
    await page.mouse.wheel(0, -3000);

    // CSV import
    await L.nav(page, 'Leads');
    await page.getByRole('link', { name: 'Import' }).click();
    await L.caption(page, 'Import past leads or a portal export (99acres, MagicBricks, Housing.com)');
    const csv = [
      'Name,Mobile,Email,City,Source,Requirement,Budget',
      'Kavita Deshmukh,9890012345,kavita.d@example.com,Pune,99acres,2 BHK ready by 2028,90 lakh',
      'Sameer Khan,9823344556,,Pune,MagicBricks,3 BHK east facing,1.3 Cr',
      'Ritu Agarwal,9765432109,ritu.a@example.com,Mumbai,Housing.com,2 BHK investment,85 lakh',
      'Nikhil Joshi,9881122334,nikhil.j@example.com,Pune,NoBroker,3 BHK with parking,1.2 Cr',
      'Farah Sheikh,9819988776,farah@example.com,Pune,99acres,2 BHK,95 lakh',
      'Amit K,9822011345,,Pune,MagicBricks,3 BHK,1.25 Cr',
      'Bad Row,12345,,Pune,99acres,,',
    ].join('\n');
    await page.locator('#csv-text').fill(csv);
    await page.getByRole('button', { name: 'Read rows' }).click();
    await page.locator('#d-project').selectOption({ label: 'Skyline Residency' });
    await page.locator('#d-campaign').fill('Portal leads Dec');
    await page.getByRole('button', { name: 'Check rows' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Check first: nothing is saved. Bad phone rejected, Amit spotted as a repeat', 2600);
    await page.getByRole('button', { name: /^Import \d/ }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Imported: new leads created, the repeat joined Amit\'s existing lead');

    // Walk-in entered by hand
    await L.nav(page, 'Leads');
    await page.getByRole('button', { name: 'New lead' }).click();
    await L.caption(page, 'A walk-in customer, entered by hand at the site office');
    await page.locator('form #fullName').fill('Deepak Nair');
    await page.locator('form #phone').fill('9845012399');
    await page.locator('form #email').fill('deepak.nair@example.com');
    await page.locator('form #city').fill('Pune');
    if (await page.locator('#source').count() > 1) await L.issue(run, { severity: 'Low', title: 'Duplicate element ids on the Leads page', step: 'New lead form', detail: 'The New lead form and the list filters both use id="source" (and similar), so the form labels point at the wrong control for screen readers and keyboard users.' });
    await page.locator('form #source').selectOption('WALK_IN');
    await page.locator('form #projectId').selectOption({ label: 'Skyline Residency' });
    await page.locator('form #budgetMax').fill('9000000');
    await page.locator('form #requirements').fill('2 BHK for parents, ground or first floor preferred');
    await page.getByRole('button', { name: 'Save lead' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Saved');

    await L.nav(page, 'Leads');
    await L.caption(page, 'All leads in one list: search, filter by stage, source, owner and overdue first calls', 2400);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
