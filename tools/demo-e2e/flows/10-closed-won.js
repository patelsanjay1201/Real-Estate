// Flow 10: Closed won. Suresh (CRM) sends Amit's agreement for sale and records the signing; Anjali
// (Sales Manager), a second person, confirms it. With the signed agreement confirmed, an approved
// payment plan and everything due so far paid (flow 6), the lead moves to Closed won by itself.
const L = require('../lib');

const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const agreement = (page) => page.locator('section[aria-label^="Agreement for sale"]').first();

(async () => {
  const run = await L.start('10-closed-won');
  const { page } = run;
  try {
    await L.login(page, 'crm');
    await L.openLead(page, 'Amit Kulkarni');
    await agreement(page).scrollIntoViewIfNeeded();
    await L.caption(page, 'Amit is Booked. Nobody can mark a deal won by hand: the agreement and payments decide', 2600);

    await agreement(page).getByRole('button', { name: 'Mark as sent to the customer' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Agreement for sale sent to Amit: the lead moves to "Agreement pending"', 2200);

    await agreement(page).getByRole('button', { name: 'Record signing' }).click();
    await agreement(page).getByLabel('Signed on').fill(istToday());
    await agreement(page).getByLabel(/Registration or document number/).fill('PUN-REG-2026-04571 (sample)');
    await L.caption(page, 'Amit signed today: Suresh records the date and the registration number');
    await agreement(page).getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Recorded, but it counts only after a second person confirms it', 2200);
    await L.logout(page);

    await L.login(page, 'manager');
    await L.openLead(page, 'Amit Kulkarni');
    await agreement(page).scrollIntoViewIfNeeded();
    await L.caption(page, 'Anjali (Sales Manager) checks the signed agreement');
    await agreement(page).getByRole('button', { name: 'Confirm signed agreement' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Confirmed: signed agreement, approved plan, and everything due so far is paid', 2400);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(600);
    await L.caption(page, 'So Amit moves to "Closed won" by himself, with every step on the timeline', 2400);
    const timeline = page.getByRole('heading', { name: 'Timeline' }).first();
    if (await L.shows(timeline, 3000)) {
      await timeline.scrollIntoViewIfNeeded();
      await L.caption(page, 'Timeline: agreement sent, signing recorded, confirmed by Anjali, stage moves', 2400);
    }

    await L.nav(page, 'Pipeline');
    await page.waitForTimeout(800);
    const won = page.getByText('Closed won', { exact: true }).first();
    if (await L.shows(won, 3000)) await won.scrollIntoViewIfNeeded();
    await L.caption(page, 'The pipeline board shows the won deal in its column', 2000);
    await L.logout(page);

    await L.login(page, 'head');
    await L.nav(page, 'Analytics');
    await L.caption(page, 'Vikram (Sales Head) sees the win in the funnel and the bookings figures', 2400);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
