// Flow 7: The customer's view. Amit signs in to the customer portal with a one-time code sent by
// email and sees his booking, payment schedule, receipt, onboarding progress and documents.
const L = require('../lib');

(async () => {
  const run = await L.start('07-customer-portal');
  const { page } = run;
  try {
    const email = 'amit.kulkarni@example.com';
    const since = Date.now();
    await page.goto(`${L.BASE}/portal/login?org=skyline`);
    await L.caption(page, 'Amit opens the link from his welcome email: the customer portal');
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click();
    await L.caption(page, 'A 6-digit code is emailed (here it lands in the local Mailpit inbox)');
    const code = await L.mailpitLatest(email, (m) => (new Date(m.Date).getTime() >= since - 5000 ? /\b(\d{6})\b/.exec(`${m.Subject} ${m.Text}`)?.[1] : null));
    if (!code) throw new Error('No sign-in code email arrived');
    await page.getByLabel('Sign-in code').fill(code);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForLoadState('networkidle');
    await L.caption(page, 'Amit\'s confirmed bookings');
    await page.getByRole('link').filter({ hasText: /BK-1|A-602/ }).first().click();
    await page.waitForLoadState('networkidle');
    await L.caption(page, 'Booking A-602: agreed price, payment schedule with installment status', 2600);
    await page.mouse.wheel(0, 600);
    await L.caption(page, 'Receipts for confirmed payments, onboarding progress and his documents (read-only)', 2600);
    await page.mouse.wheel(0, 900);
    await L.caption(page, 'Only verified money and his own records are shown', 1800);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
