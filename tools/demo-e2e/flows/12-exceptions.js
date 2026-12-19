// Flow 12: When things go wrong. A booked unit cannot be offered twice; a booking request with too
// big a discount is rejected by a second person and the unit is released; a payment whose money
// never arrived is rejected by Finance; a lead that bought elsewhere is closed as lost, with the reason.
const L = require('../lib');

const istDate = (days) => new Date(Date.now() + days * 864e5 + 5.5 * 3600e3).toISOString().slice(0, 10);

/** An open lead that Anjali's team owns, from the leads captured in flows 2 and 3. */
async function openTeamLead(page, names) {
  for (const n of names) {
    await page.goto(`${L.BASE}/leads`);
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.getByPlaceholder('Name, phone or email').fill(n);
    await page.waitForTimeout(800);
    const link = page.getByRole('link', { name: new RegExp(n) }).first();
    if (await L.shows(link, 2500)) {
      await link.click();
      await page.waitForURL(/\/leads\/[0-9a-f-]{36}/);
      await page.waitForLoadState('networkidle').catch(() => {});
      if (await L.shows(page.getByRole('button', { name: 'Book a unit' }), 3000)) return n;
    }
  }
  throw new Error(`None of these leads can be booked: ${names.join(', ')}`);
}

(async () => {
  const run = await L.start('12-exceptions');
  const { page } = run;
  try {
    // 1. No double booking.
    await L.login(page, 'manager');
    const name = await openTeamLead(page, ['Rohan', 'Sneha', 'Deepak', 'Farah', 'Nitin', 'Sameer', 'Kavita']);
    L.state.set('exceptionLead', name);
    await page.getByRole('heading', { name: 'Bookings' }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Book a unit' }).click();
    const proj = page.locator('#bk-project');
    const chosen = await proj.evaluate((el) => el.options[el.selectedIndex]?.text ?? '');
    if (chosen !== 'Skyline Residency') await proj.selectOption({ label: 'Skyline Residency' });
    await page.locator('#bk-unit option').nth(1).waitFor({ state: 'attached' });
    const offered = await page.locator('#bk-unit option').allTextContents();
    if (offered.some((o) => /A-602/.test(o))) {
      await L.issue(run, { severity: 'Critical', title: 'A booked unit is offered again', step: 'Book a unit', detail: `A-602 (booked by Amit) is in the unit list: ${offered.join(' | ')}` });
    }
    await L.caption(page, 'A-602 is Amit\'s, so it is not even offered. Two people cannot book one flat', 2600);
    const unit = page.locator('#bk-unit option').filter({ hasText: /A-6\d\d|A-5\d\d/ }).first();
    const value = (await unit.count()) ? await unit.getAttribute('value') : await page.locator('#bk-unit option').nth(1).getAttribute('value');
    await page.locator('#bk-unit').selectOption(value);
    const label = await page.locator('#bk-unit option:checked').textContent();
    const list = /₹\s?([\d,]+)/.exec(label ?? '')?.[1];
    const listPrice = list ? Number(list.replace(/,/g, '')) : 12000000;
    const agreed = Math.round((listPrice * 0.92) / 1000) * 1000;
    await page.locator('#bk-agreed').fill(agreed.toLocaleString('en-IN'));
    await page.locator('#bk-notes').fill('Customer asks for 8% off to close this week');
    await L.caption(page, 'Anjali requests a booking at 8% below the list price');
    await page.getByRole('button', { name: 'Request booking' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'The unit is reserved while it waits, and Anjali cannot approve her own request', 2600);
    await L.logout(page);

    // 2. A second person rejects it; the unit is free again.
    await L.login(page, 'head');
    await L.nav(page, 'Bookings');
    await L.caption(page, 'Vikram (Sales Head) sees bookings waiting for approval');
    await L.openLead(page, name);
    await page.getByRole('heading', { name: 'Bookings' }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Reject', exact: true }).first().click();
    await page.getByLabel(/Why is it rejected/).fill('8% is above the 3% we can give this month; offer 3% with free parking');
    await L.caption(page, 'Too big a discount: he rejects it, with the reason');
    await page.getByRole('button', { name: 'Reject booking' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Rejected: the reason is on the timeline and the unit is available again', 2400);
    await L.logout(page);

    // 3. A payment that never reached the bank.
    await L.login(page, 'crm');
    await L.openLead(page, 'Amit Kulkarni');
    await page.getByRole('button', { name: 'Record a payment' }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Record a payment' }).click();
    await page.locator('input[id^="pay-amt"]').fill('24,50,000');
    await page.locator('input[id^="pay-on"]').fill(istDate(0));
    await page.locator('input[id^="pay-ref"]').fill('Cheque 004512, ICICI');
    await page.getByRole('button', { name: 'Record payment' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Suresh records Amit\'s cheque for the agreement installment', 2200);
    await L.logout(page);

    await L.login(page, 'finance');
    await L.nav(page, 'Payments');
    const reject = page.getByRole('button', { name: 'Reject', exact: true }).first();
    if (!(await L.shows(reject, 4000))) {
      await L.openLead(page, 'Amit Kulkarni');
      await page.getByRole('button', { name: 'Confirm received' }).scrollIntoViewIfNeeded();
    }
    await L.caption(page, 'Divya (Finance) checks the bank statement: the cheque bounced', 2200);
    await page.getByRole('button', { name: 'Reject', exact: true }).first().click();
    await page.getByLabel(/Why is it rejected/).fill('Cheque 004512 returned unpaid (insufficient funds)');
    await page.getByRole('button', { name: 'Reject payment' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Rejected: it never counts as received, and the installment stays due', 2400);
    await L.logout(page);

    // 4. A lead that bought elsewhere.
    await L.login(page, 'manager');
    await openTeamLead(page, ['Kavita', 'Sameer', 'Nitin', 'Farah', 'Deepak', 'Sneha', 'Rohan'].filter((n) => n !== name));
    await page.locator('#move-to').selectOption({ label: 'Closed lost' });
    await page.getByLabel('Reason').fill('Bought a ready flat in Wakad');
    await L.caption(page, 'This customer bought elsewhere: closing a lead as lost needs a reason', 2200);
    await page.getByRole('button', { name: 'Move', exact: true }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Closed lost: the reason is on the timeline and the lead leaves the open pipeline', 2400);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
