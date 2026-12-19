// Flow 13: Settings an administrator controls. Neha (Org Admin) adds a branch, invites a new sales
// executive, reviews what each role may do, adds a step to the onboarding checklist, and finds every
// change in the audit log.
const L = require('../lib');

(async () => {
  const run = await L.start('13-settings');
  const { page } = run;
  try {
    await L.login(page, 'admin');

    // Organization structure
    await L.nav(page, 'Organization');
    await L.caption(page, 'Organization: company, branches, departments and teams. Data scope follows this tree', 2600);
    const add = page.getByRole('button', { name: '+ Add branch' }).first();
    if (await L.shows(add, 3000)) {
      await add.click();
      await page.getByPlaceholder('New branch name').fill('Hinjewadi Site Office');
      await L.caption(page, 'A new site office opens: add it as a branch');
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.waitForTimeout(1200);
      await L.caption(page, 'Branch added');
    }

    // Members
    await L.nav(page, 'Members');
    await L.caption(page, 'Members: everyone in the company, with their role and status');
    await page.getByRole('button', { name: 'Invite member' }).click();
    await page.getByLabel('Full name').fill('Ravi Deshpande');
    await page.getByLabel('Email').fill(`ravi.sales+${Date.now() % 100000}@skyline.demo`);
    await page.locator('#role').selectOption({ label: 'Sales Executive' });
    await L.caption(page, 'Invite a new sales executive; he sets his own password from the email', 2400);
    await page.getByRole('button', { name: 'Send invitation' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Invitation sent. Nobody can give a role more rights than they hold themselves', 2600);

    // Roles
    await L.nav(page, 'Roles');
    await L.caption(page, 'Roles: what each role may do, and how much data it sees (own, team, branch, company)', 2800);
    await page.mouse.wheel(0, 600);
    await L.caption(page, 'Only roles with "customer:pii:read" see full phone numbers and emails', 2400);

    // Onboarding checklist template
    await L.nav(page, 'Onboarding');
    await page.getByRole('radio', { name: 'Checklist steps' }).click();
    await page.waitForTimeout(800);
    await L.caption(page, 'The onboarding checklist every confirmed booking starts with', 2200);
    await page.getByRole('button', { name: 'Add a step' }).click();
    const steps = page.locator('input[aria-label$=" name"][aria-label^="Step "]');
    const n = await steps.count();
    await steps.nth(n - 1).fill('Home loan sanction letter (if a loan is taken)');
    await steps.nth(n - 1).scrollIntoViewIfNeeded();
    await L.caption(page, 'Add a step: home loan sanction letter, due 21 days after the booking', 2400);
    const due = page.getByLabel(`Step ${n} due in days`);
    if (await due.count()) await due.fill('21');
    const req = page.getByLabel(`Step ${n} required`);
    if ((await req.count()) && (await req.isChecked())) await req.uncheck();
    await page.getByRole('button', { name: 'Save steps' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Saved: bookings approved from now on get the new step; running checklists keep theirs', 2600);

    // Audit
    await L.nav(page, 'Audit log');
    await L.caption(page, 'The audit log: who changed what and when, including every setting above', 2400);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
