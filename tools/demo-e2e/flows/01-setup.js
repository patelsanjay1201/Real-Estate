// Flow 1: Organization, team and inventory setup, with a maker-checker price list and a unit hold.
const L = require('../lib');

(async () => {
  const run = await L.start('01-setup-and-inventory');
  const { page } = run;
  try {
    await L.login(page, 'owner');
    await L.caption(page, 'The owner lands on the overview: tasks, access and data scope');

    await L.nav(page, 'Organization');
    await L.caption(page, 'Organization: company, branch, department and team structure (built for the demo)');
    await page.mouse.wheel(0, 500);
    await L.caption(page, 'Each team has a manager; data scope follows this structure');

    await L.nav(page, 'Members');
    await L.caption(page, 'Members: one person per role, each invited by email and accepted');
    await L.nav(page, 'Roles');
    await L.caption(page, 'Nine system roles with fixed permissions; custom roles can be added');

    // Project
    await L.nav(page, 'Projects');
    await L.caption(page, 'Create the first project: Skyline Residency, Baner, Pune');
    await page.getByRole('button', { name: 'New project' }).click();
    await page.getByLabel('Project name').fill('Skyline Residency');
    await page.getByLabel('Company').selectOption({ label: 'Skyline Developers Pvt Ltd' });
    await page.getByLabel('Status').selectOption('LAUNCHED');
    await page.getByLabel('City').fill('Pune');
    await page.getByLabel('Locality').fill('Baner');
    await page.getByLabel('RERA number').fill('P52100054321');
    await page.getByLabel('Possession date').fill('2028-12-31');
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('link', { name: /Skyline Residency/ }).click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
    await page.waitForLoadState('networkidle');
    L.state.set('projectUrl', page.url());

    await page.getByRole('tab', { name: 'Setup' }).click();
    await L.caption(page, 'Setup: towers and unit types');
    for (const [name, floors] of [['A', '12'], ['B', '12']]) {
      await page.getByLabel('Name', { exact: true }).first().fill(name);
      await page.locator('#tower-floors').fill(floors);
      await page.getByRole('button', { name: 'Add tower' }).click();
      await page.waitForTimeout(600);
    }
    for (const [name, beds] of [['2 BHK', '2'], ['3 BHK', '3']]) {
      await page.locator('#type-name').fill(name);
      await page.locator('#type-bedrooms').fill(beds);
      await page.getByRole('button', { name: 'Add type' }).click();
      await page.waitForTimeout(600);
    }
    await L.caption(page, 'Import 24 units at once from a spreadsheet (all or nothing)');
    const rows = ['unitNumber,unitType,tower,floor,carpetAreaSqft,facing'];
    for (const t of ['A', 'B']) for (let f = 1; f <= 6; f++) for (const [n, type, area, facing] of [['01', '2 BHK', '845', 'East'], ['02', '3 BHK', '1180', 'North-East']]) rows.push(`${t}-${f}${n},${type},${t},${f},${area},${facing}`);
    await page.locator('#import-csv').fill(rows.join('\n'));
    await page.getByRole('button', { name: /^Import/ }).click();
    await page.waitForTimeout(1500);
    await L.caption(page, 'Units imported');

    // Price list: maker
    await page.getByRole('tab', { name: 'Price lists' }).click();
    await L.caption(page, 'Price list: the owner prepares launch prices (maker)');
    await page.getByRole('button', { name: 'New price list' }).click();
    await page.locator('#pl-name').fill('Launch price, Phase 1');
    const prices = ['unitNumber,price'];
    for (const t of ['A', 'B']) for (let f = 1; f <= 6; f++) {
      prices.push(`${t}-${f}01,${8500000 + f * 75000}`);
      prices.push(`${t}-${f}02,${11800000 + f * 100000}`);
    }
    await page.locator('#pl-csv').fill(prices.join('\n'));
    await page.getByRole('button', { name: 'Save as draft' }).click();
    await page.waitForTimeout(1000);
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await page.waitForTimeout(1000);
    await L.caption(page, 'Submitted for approval. The maker cannot approve their own price list');
    if (await page.getByRole('button', { name: 'Approve and apply prices' }).isVisible().catch(() => false)) {
      await L.issue(run, { severity: 'High', title: 'Price list submitter is offered the Approve button', step: 'Price list maker-checker', detail: 'The person who submitted the price list sees "Approve and apply prices".' });
    }
    await L.logout(page);

    // Checker
    await L.login(page, 'head');
    await page.goto(L.state.get('projectUrl'));
    await page.getByRole('tab', { name: 'Price lists' }).click();
    await page.getByText('Launch price, Phase 1').first().click();
    await L.caption(page, 'Vikram (Sales Head) reviews the prices and approves (checker)');
    await page.getByRole('button', { name: 'Approve and apply prices' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Prices are now live on every unit');

    await page.getByRole('tab', { name: 'Inventory' }).click();
    await L.caption(page, 'Inventory grid: every unit by tower and floor, coloured by status');
    await page.getByRole('button', { name: /Unit A-501/ }).click();
    await L.caption(page, 'Unit A-501: area, facing and approved price');
    await page.getByRole('button', { name: 'Hold', exact: true }).click();
    await page.locator('#hours').fill('24');
    await page.locator('#note').fill('Holding for a walk-in family, decision tomorrow');
    await page.getByRole('button', { name: 'Place hold' }).click();
    await page.waitForTimeout(1200);
    await L.caption(page, 'Held for 24 hours: nobody else can hold or book it meanwhile');
    await page.getByRole('button', { name: 'Release hold' }).click();
    await page.waitForTimeout(800);
    await L.caption(page, 'Hold released: the unit is available again');

    await L.logout(page);
    await L.login(page, 'owner');
    await L.nav(page, 'Audit log');
    await L.caption(page, 'Audit log: every change above, who did it and when (append-only)');
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
