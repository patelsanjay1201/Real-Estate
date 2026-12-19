// Flow 4: The sales team at work. Presales enters a phone inquiry that turns out to be a duplicate,
// the manager merges it, and a salesperson works a lead: first call, requirements, stage moves,
// AI qualification, pipeline and tasks.
const L = require('../lib');

const tomorrowAt = (h, m = 0) => {
  const d = new Date(Date.now() + 24 * 3600e3);
  const ist = new Date(d.getTime() + 5.5 * 3600e3);
  return `${ist.toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

(async () => {
  const run = await L.start('04-sales-team-at-work');
  const { page } = run;
  try {
    // Presales: a phone inquiry
    await L.login(page, 'presales');
    await L.caption(page, 'Karan (presales) takes a phone call and enters the inquiry');
    await L.nav(page, 'Leads');
    await page.getByRole('button', { name: 'New lead' }).click();
    await page.locator('#nl-fullName').fill('Sneha Kulkarni');
    await page.locator('#nl-phone').fill('9730055501');
    await page.locator('#nl-email').fill('sneha.k@example.com');
    await page.locator('#nl-city').fill('Pune');
    await page.locator('#nl-source').selectOption('INCOMING_CALL');
    await page.locator('#nl-projectId').selectOption({ label: 'Skyline Residency' });
    await page.locator('#nl-requirements').fill('Called from her office number. Wants 3 BHK brochure and price sheet.');
    await page.getByRole('button', { name: 'Save lead' }).click();
    await page.waitForURL(/\/leads\/[0-9a-f-]{36}/).catch(() => {});
    await page.waitForLoadState('networkidle');
    await L.caption(page, 'Saved. Different phone number, so it is a new lead for now');
    await L.logout(page);

    // Manager: duplicates and merge
    await L.login(page, 'manager');
    await L.openLead(page, 'Sneha Kulkarni');
    const dup = page.getByRole('heading', { name: 'Possible duplicates' });
    if (await L.shows(dup)) {
      await dup.scrollIntoViewIfNeeded();
      await L.caption(page, 'Anjali (manager) sees a possible duplicate: same email as the Instagram lead', 2400);
      await page.getByRole('button', { name: 'Merge into this lead' }).first().click();
      await L.caption(page, 'Merge keeps the original source and campaign, both timelines and the second number', 2600);
      await page.getByRole('button', { name: 'Yes, merge' }).click();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(1500);
      await L.caption(page, 'Merged into one customer record');
    } else {
      await L.issue(run, { severity: 'Medium', title: 'Possible duplicate not shown for a lead with the same email', step: 'Duplicate check', detail: 'A phone inquiry with the same email as an Instagram lead did not show the Possible duplicates card.' });
    }
    await L.nav(page, 'Leads');
    await page.getByRole('checkbox', { name: 'First call overdue' }).check();
    await page.waitForLoadState('networkidle');
    await L.caption(page, 'Manager view: leads whose first call is overdue (SLA), across the team', 2400);
    await L.logout(page);

    // Salesperson
    await L.login(page, 'rahul');
    await L.caption(page, 'Rahul (sales executive) starts the day: his tasks and follow-ups');
    await L.nav(page, 'Tasks');
    await L.caption(page, 'First-call tasks were created automatically for each new lead');
    await L.openLead(page, 'Amit Kulkarni');
    await L.caption(page, 'Amit Kulkarni, from the website form');
    await page.locator('#body').fill('Spoke to Amit. Wants a 3 BHK on floor 5 or 6, East or North-East. Budget up to 1.25 Cr. Home loan from HDFC in process. Will visit tomorrow 11 AM.');
    await page.locator('#minutes').fill('6');
    await page.locator('#log-follow').fill(tomorrowAt(11));
    await page.locator('#body').locator('xpath=ancestor::form').getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'First call logged: the response SLA stops and the first-call task closes');

    await page.getByRole('button', { name: 'Edit' }).first().click();
    await page.locator('#d-type').selectOption({ label: '3 BHK' }).catch(() => {});
    await page.locator('#d-min').fill('11000000');
    await page.locator('#d-max').fill('12500000');
    await page.locator('#d-bed').fill('3');
    await page.getByRole('button', { name: 'Save' }).last().click();
    await page.waitForTimeout(1000);
    await L.caption(page, 'Requirements captured: 3 BHK, ₹1.10 to 1.25 Cr');

    // The connected call already moved the lead to Contacted (fix F-03).
    await page.locator('#move-to').selectOption({ label: 'Qualified' });
    await page.getByRole('button', { name: 'Move', exact: true }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'The call moved the lead to Contacted; now Qualified (Qualified requires project and budget)');

    // AI qualification
    const card = page.getByRole('heading', { name: 'AI qualification' });
    if (await L.shows(card)) {
      await card.scrollIntoViewIfNeeded();
      await page.getByRole('button', { name: 'Suggest' }).click();
      await L.caption(page, 'AI qualification: the local model reads the lead (no name, phone or email) and suggests', 2000);
      const accept = page.getByRole('button', { name: 'Accept qualification and score' });
      try {
        await accept.waitFor({ timeout: 150000 });
        await L.caption(page, 'Suggestion shown as AI output with reasons and missing information, until a person accepts', 3000);
        await accept.click();
        await page.waitForTimeout(1200);
        await L.caption(page, 'Accepted: qualification and score applied, marked as AI-sourced');
      } catch {
        await L.issue(run, { severity: 'Medium', title: 'AI qualification gave no usable suggestion', step: 'AI qualification', detail: 'After pressing Suggest, no suggestion with an Accept button appeared (language model not connected, slow, or the answer was marked invalid).' });
      }
    } else {
      await L.issue(run, { severity: 'Low', title: 'AI qualification card not shown', step: 'AI qualification', detail: 'The AI qualification card is not on the lead page for this user.' });
    }
    await page.mouse.wheel(0, 1600);
    await L.caption(page, 'Timeline: every call, stage move and change, filterable to conversation or changes', 2200);

    await L.nav(page, 'Pipeline');
    await L.caption(page, 'Pipeline board: Rahul\'s leads by stage', 2400);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
