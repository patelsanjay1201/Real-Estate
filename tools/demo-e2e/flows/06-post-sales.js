// Flow 6: Post-sales. CRM runs the onboarding checklist and uploads KYC; a manager verifies the
// document; CRM sets the payment plan and Finance approves it; CRM records the booking amount and
// Finance confirms it (receipt); CRM gives Amit access to the customer portal.
const L = require('../lib');
const fs = require('fs');
const path = require('path');
const os = require('os');

function samplePdf(title) {
  const body = `BT /F1 18 Tf 72 720 Td (${title}) Tj ET\nBT /F1 11 Tf 72 690 Td (SAMPLE document for the demo - not a real KYC record) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const f = path.join(os.tmpdir(), `${title.replace(/\W+/g, '-')}.pdf`);
  fs.writeFileSync(f, out);
  return f;
}
const istDate = (days) => new Date(Date.now() + days * 864e5 + 5.5 * 3600e3).toISOString().slice(0, 10);
const step = (page, name) => page.locator('li').filter({ hasText: name }).last();

(async () => {
  const run = await L.start('06-onboarding-documents-payments');
  const { page } = run;
  try {
    await L.login(page, 'crm');
    await L.nav(page, 'Onboarding');
    await L.caption(page, 'Suresh (CRM) sees every onboarding checklist in progress, with overdue steps');
    await L.openLead(page, 'Amit Kulkarni');
    await page.getByRole('heading', { name: /Onboarding ·/ }).first().scrollIntoViewIfNeeded();
    await L.caption(page, 'Checklist for booking BK-1, each step due a set number of days after approval');

    await step(page, 'Welcome call').getByRole('button', { name: 'Mark done' }).click();
    await page.locator('form').filter({ has: page.getByRole('button', { name: 'Mark done' }) }).getByRole('textbox').fill('Welcomed Amit and his wife; explained next steps and payment schedule');
    await page.locator('form').getByRole('button', { name: 'Mark done' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Welcome call done');

    await step(page, 'KYC').getByRole('button', { name: 'Attach file' }).click();
    await page.locator('input[type=file]').first().setInputFiles(samplePdf('Amit Kulkarni PAN card'));
    await page.locator('select[id^="doc-cat"]').first().selectOption({ index: 1 }).catch(() => {});
    await page.locator('input[id^="doc-note"]').first().fill('PAN card copy (sample)');
    await page.locator('form').filter({ has: page.locator('input[type=file]') }).getByRole('button', { name: 'Upload' }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'KYC file attached to the step: the file type is checked from its contents');
    await step(page, 'KYC').getByRole('button', { name: 'Mark done' }).click();
    await page.locator('form').getByRole('button', { name: 'Mark done' }).click();
    await page.waitForTimeout(1200);

    // Payment plan
    await page.getByRole('button', { name: 'Set up a plan' }).scrollIntoViewIfNeeded();
    await L.caption(page, 'Payment plan: installments that must add up exactly to the agreed price');
    await page.getByRole('button', { name: 'Set up a plan' }).click();
    const plan = [
      ['Booking amount (10%)', istDate(0), '12,25,000'],
      ['On agreement (20%)', istDate(30), '24,50,000'],
      ['On slab completion (40%)', istDate(150), '49,00,000'],
      ['On possession (30%)', '2028-12-15', '36,75,000'],
    ];
    for (let i = 0; i < plan.length; i++) {
      if (i > 0 && (await page.getByLabel(`Installment ${i + 1}`, { exact: true }).count()) === 0) await page.getByRole('button', { name: 'Add installment' }).click();
      await page.getByLabel(`Installment ${i + 1}`, { exact: true }).fill(plan[i][0]);
      await page.getByLabel('Due date').nth(i).fill(plan[i][1]);
      await page.getByLabel(/^Amount/).nth(i).fill(plan[i][2]);
    }
    await L.caption(page, 'Total matches the agreed price of ₹1,22,50,000');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Send for approval' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Sent to Finance for approval');

    // Portal access
    await page.getByRole('heading', { name: 'Customer portal' }).scrollIntoViewIfNeeded();
    await L.caption(page, 'Give Amit access to the customer portal (sign-in by one-time email code)');
    await page.getByRole('button', { name: /Give portal access/ }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Welcome email sent with the portal link');
    await L.logout(page);

    // Manager verifies the document
    await L.login(page, 'manager');
    await L.openLead(page, 'Amit Kulkarni');
    await page.getByRole('heading', { name: 'Documents' }).scrollIntoViewIfNeeded();
    await L.caption(page, 'Anjali verifies the KYC document (someone other than the uploader)');
    await page.getByRole('button', { name: 'Verify' }).first().click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Verified');
    await L.logout(page);

    // Finance approves the plan
    await L.login(page, 'finance');
    await L.nav(page, 'Payments');
    await L.caption(page, 'Divya (Finance): payments to confirm, plans to approve, overdue installments, refunds', 2400);
    await page.getByText('Plans to approve', { exact: true }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Plans to approve: Amit\'s plan is waiting for Finance', 2000);
    const link = page.getByRole('link', { name: /Amit Kulkarni/ }).first();
    if (await L.shows(link)) {
      await link.click();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(1500);
    }
    if (await L.shows(page.getByRole('button', { name: 'Approve plan' }), 4000)) {
      await page.getByRole('button', { name: 'Approve plan' }).scrollIntoViewIfNeeded();
      await page.getByRole('button', { name: 'Approve plan' }).click();
      await page.waitForTimeout(1200);
      await L.caption(page, 'Plan approved and locked');
    } else {
      await L.caption(page, 'Dead end: the plan opens on the lead page, which Finance is not allowed to see', 2600);
      await L.issue(run, { severity: 'Critical', title: 'Finance cannot approve payment plans (dead end)', step: 'Payments > Plans to approve > open plan', detail: 'The Payments page says plans are managed on the lead page and links there, but the Finance role has no lead access, so the lead page refuses to open. No other screen has an Approve plan button, so a plan sent for approval can never be approved by Finance. The same applies to refunds that need the booking card.' });
      await L.nav(page, 'Payments');
    }
    await L.logout(page);

    // CRM records the booking amount
    await L.login(page, 'crm');
    await L.openLead(page, 'Amit Kulkarni');
    await page.getByRole('button', { name: 'Record a payment' }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Record a payment' }).click();
    await page.locator('input[id^="pay-amt"]').fill('12,25,000');
    await page.locator('input[id^="pay-on"]').fill(istDate(0));
    await page.locator('input[id^="pay-ref"]').fill('UTR HDFC0000123456');
    await page.getByRole('button', { name: 'Record payment' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Booking amount recorded: it counts only after Finance confirms it against the bank statement', 2600);
    await L.logout(page);

    await L.login(page, 'finance');
    await L.nav(page, 'Payments');
    if (await L.shows(page.getByRole('button', { name: 'Confirm received' }))) {
      await L.caption(page, 'Divya confirms the payment from the Payments page');
      await page.getByRole('button', { name: 'Confirm received' }).first().click();
    } else {
      await L.openLead(page, 'Amit Kulkarni');
      await page.getByRole('button', { name: 'Confirm received' }).scrollIntoViewIfNeeded();
      await L.caption(page, 'Divya confirms the payment');
      await page.getByRole('button', { name: 'Confirm received' }).click();
    }
    await page.waitForTimeout(1500);
    await L.caption(page, 'Confirmed: a receipt number is issued and the first installment shows as paid', 2600);
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
