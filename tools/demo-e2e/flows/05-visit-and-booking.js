// Flow 5: Site visit and booking with approval. Rahul schedules and completes Amit's site visit,
// requests a booking for unit A-602 at a small discount, and Anjali (manager) approves it.
const L = require('../lib');

const istLocal = (msFromNow) => {
  const d = new Date(Date.now() + msFromNow + 5.5 * 3600e3);
  d.setUTCMinutes(Math.ceil(d.getUTCMinutes() / 15) * 15, 0, 0);
  return d.toISOString().slice(0, 16);
};

(async () => {
  const run = await L.start('05-site-visit-and-booking');
  const { page } = run;
  try {
    await L.login(page, 'rahul');
    await L.openLead(page, 'Amit Kulkarni');
    await page.getByRole('heading', { name: 'Site visits' }).scrollIntoViewIfNeeded();
    await L.caption(page, 'Schedule a site visit for Amit at Skyline Residency');
    await page.getByRole('button', { name: 'Schedule a visit' }).click();
    await page.locator('#sv-project').selectOption({ label: 'Skyline Residency' });
    await page.locator('#sv-when').fill(istLocal(60 * 60e3));
    await page.locator('#sv-notes').fill('Show A-602 and B-602 sample flats; bring the cost sheet');
    await page.getByRole('button', { name: 'Schedule visit' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Visit booked: Rahul gets a site-visit task and the lead moves to "Site visit scheduled"', 2600);

    await L.nav(page, 'Site visits');
    await L.caption(page, 'Site visits by day, with host, status and project filters');
    await L.openLead(page, 'Amit Kulkarni');
    await page.getByRole('heading', { name: 'Site visits' }).scrollIntoViewIfNeeded();
    await L.caption(page, 'After the visit: record the outcome');
    await page.getByRole('button', { name: 'Record outcome' }).click();
    await page.getByRole('radio', { name: /Hot/ }).check();
    await page.getByLabel('Feedback').fill('Loved A-602 (East facing, floor 6). Wife wants to see the clubhouse plans. Asked for 2% discount.');
    await page.getByLabel('Next step (optional)').fill('Share cost sheet with 1.2% discount approved by manager');
    await page.getByRole('button', { name: 'Save outcome' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Outcome saved: lead moves to "Site visit completed"');
    await page.locator('#move-to').selectOption({ label: 'Negotiation' });
    await page.getByRole('button', { name: 'Move', exact: true }).click();
    await page.waitForTimeout(1000);
    await L.caption(page, 'Negotiation');

    // Booking request
    await page.getByRole('heading', { name: 'Bookings' }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Book a unit' }).click();
    // The form starts on the lead's project. Choosing the same project again empties the unit list
    // without reloading it (see the fix list), so only choose it when it is not already selected.
    const proj = page.locator('#bk-project');
    const chosen = await proj.evaluate((el) => el.options[el.selectedIndex]?.text ?? '');
    if (chosen !== 'Skyline Residency') await proj.selectOption({ label: 'Skyline Residency' });
    await page.locator('#bk-unit option', { hasText: 'A-602' }).first().waitFor({ state: 'attached' });
    const opt = await page.locator('#bk-unit option', { hasText: 'A-602' }).first().getAttribute('value');
    await page.locator('#bk-unit').selectOption(opt);
    await L.caption(page, 'Only available units with an approved price can be chosen');
    await page.locator('#bk-agreed').fill('1,22,50,000');
    await page.locator('#bk-notes').fill('1.2% discount agreed after site visit; token cheque on approval');
    await page.getByRole('button', { name: 'Request booking' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Booking requested: A-602 is reserved and the lead moves to "Booking initiated"', 2600);
    if (await L.shows(page.getByRole('button', { name: 'Approve', exact: true }), 1500)) {
      await L.issue(run, { severity: 'High', title: 'Booking requester is offered Approve', step: 'Booking approval', detail: 'The salesperson who requested the booking sees an Approve button.' });
    }
    await L.logout(page);

    // Approval
    await L.login(page, 'manager');
    await L.nav(page, 'Bookings');
    await L.caption(page, 'Anjali (manager) sees bookings waiting for her decision');
    await L.openLead(page, 'Amit Kulkarni');
    await page.getByRole('heading', { name: 'Bookings' }).scrollIntoViewIfNeeded();
    await L.caption(page, 'She checks the unit, list price, agreed price and discount, then approves (maker-checker)', 2600);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await page.waitForTimeout(2000);
    await L.caption(page, 'Approved: A-602 is BOOKED, the lead is "Booked" and the onboarding checklist starts', 2800);
    await page.mouse.wheel(0, 500);
    await L.caption(page, 'Onboarding checklist inside the confirmed booking', 2000);

    await L.nav(page, 'Projects');
    await page.getByRole('link', { name: /Skyline Residency/ }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await page.getByRole('tab', { name: 'Inventory' }).click().catch(() => {});
    await L.caption(page, 'Inventory now shows A-602 as booked');
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
