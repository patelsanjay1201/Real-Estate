// Flow 11: Security. The owner chooses the two-step sign-in methods and makes Finance use one;
// Divya (Finance) turns on email codes and signs in with one; Meera (Marketing Manager) sees
// customers' phone numbers and emails masked; Pooja resets a forgotten password by email.
const L = require('../lib');

/** The newest email to `to` sent after `since` that `pick` accepts; the value pick returns. */
async function mailAfter(to, since, pick) {
  return L.mailpitLatest(to, (msg) => (new Date(msg.Date).getTime() >= since - 1000 ? pick(msg) : null));
}
const codeFrom = (msg) => /(\d{6}) is your Real Estate OS code/.exec(msg.Subject)?.[1] ?? null;

async function signInFields(page, who) {
  await page.getByLabel(/email/i).fill(L.USERS[who].email);
  await page.getByLabel(/password/i).fill(L.PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
}

(async () => {
  const run = await L.start('11-security');
  const { page } = run;
  try {
    // 1. The owner sets the company's sign-in rules.
    await L.login(page, 'owner');
    await L.nav(page, 'Organization');
    const box = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save sign-in settings' }) });
    await box.scrollIntoViewIfNeeded();
    await L.caption(page, 'Sanjay (Owner) decides how people prove it is them after their password', 2400);
    const set = async (id, on) => { const c = box.locator(`#${id}`); if ((await c.count()) && (await c.isChecked()) !== on) await c.click(); };
    await set('method-totp', true);
    await set('method-email', true);
    await set('method-sms', false);
    for (const id of await box.locator('input[id^="role-"]').evaluateAll((els) => els.map((e) => e.id))) await set(id, id === 'role-finance');
    await L.caption(page, 'Authenticator app or email code; Finance must use one, because Finance confirms money', 2600);
    await box.getByRole('button', { name: 'Save sign-in settings' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Saved, and written to the audit log');
    await L.logout(page);

    // 2. Finance has to turn it on before anything else opens.
    await L.login(page, 'finance');
    await page.waitForURL(/\/account\/security/);
    await page.waitForLoadState('networkidle').catch(() => {});
    await L.caption(page, 'Divya (Finance) must turn on two-step sign-in before anything else opens', 2400);
    const emailItem = page.locator('li').filter({ has: page.getByRole('heading', { name: 'Email code' }) });
    let since = Date.now();
    await emailItem.getByRole('button', { name: 'Send a code' }).click();
    const setupCode = await mailAfter(L.USERS.finance.email, since, codeFrom);
    if (!setupCode) throw new Error('No setup code email arrived in Mailpit');
    await emailItem.getByLabel('Code').fill(setupCode);
    await L.caption(page, 'A 6-digit code arrives by email; it works for 10 minutes');
    await emailItem.getByRole('button', { name: 'Turn on' }).click();
    await page.getByRole('list', { name: 'Recovery codes' }).waitFor();
    await L.caption(page, 'Turned on. Recovery codes are shown once, for a lost phone or mailbox', 2400);
    // Codes can be asked for at most once every 30 seconds.
    await page.waitForTimeout(Math.max(0, since + 31_000 - Date.now()));
    await page.getByRole('button', { name: 'I have saved them' }).click();
    await page.waitForTimeout(800);
    await L.logout(page);

    // 3. The next sign-in asks for a code.
    await page.goto(`${L.BASE}/login`);
    await L.caption(page, 'Next time Divya signs in, the password alone is not enough', 1600);
    await signInFields(page, 'finance');
    await page.getByRole('button', { name: /Email me a code/ }).waitFor();
    since = Date.now();
    await page.getByRole('button', { name: /Email me a code/ }).click();
    const loginCode = await mailAfter(L.USERS.finance.email, since, codeFrom);
    if (!loginCode) throw new Error('No sign-in code email arrived in Mailpit');
    await page.getByLabel('Authentication code').fill(loginCode);
    await L.caption(page, 'She asks for a code by email and enters it');
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    await page.waitForLoadState('networkidle').catch(() => {});
    await L.caption(page, 'Signed in. Wrong codes are limited, and every sign-in is recorded');
    await L.logout(page);

    // 4. Customer details are masked for Marketing.
    await L.login(page, 'marketing');
    await L.nav(page, 'Leads');
    await L.caption(page, 'Meera (Marketing Manager) sees campaigns and leads, but phone numbers and emails are masked', 2600);
    await L.openLead(page, 'Amit Kulkarni');
    await L.caption(page, 'On the lead too: enough to tell customers apart, not enough to call them', 2400);
    await L.logout(page);

    // 5. A forgotten password.
    await page.goto(`${L.BASE}/login`);
    await page.getByRole('link', { name: 'Forgot your password?' }).click();
    await page.getByLabel('Email').fill(L.USERS.pooja.email);
    await L.caption(page, 'Pooja forgot her password');
    since = Date.now();
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await page.waitForTimeout(1000);
    await L.caption(page, 'The same answer whether or not the email exists, so nobody can probe for accounts', 2400);
    const link = await mailAfter(L.USERS.pooja.email, since, (msg) =>
      /Reset your Real Estate OS password/.test(msg.Subject) ? /(https?:\/\/\S+\/reset-password\?token=[^\s"<]+)/.exec(msg.Text)?.[1] ?? null : null,
    );
    if (!link) throw new Error('No reset email arrived in Mailpit');
    await page.goto(link);
    await page.getByLabel('New password', { exact: true }).fill(L.PASSWORD);
    await page.getByLabel('Confirm new password').fill(L.PASSWORD);
    await L.caption(page, 'The emailed link works once, for 30 minutes');
    await page.getByRole('button', { name: 'Set new password' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'New password set: her other sessions are signed out and she gets a confirmation email', 2400);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
