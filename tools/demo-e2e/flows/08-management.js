// Flow 8: Management view. Analytics, predictive "Likely to book", and the AI business assistant.
const L = require('../lib');

(async () => {
  const run = await L.start('08-analytics-scoring-assistant');
  const { page } = run;
  try {
    await L.login(page, 'head');
    await L.nav(page, 'Analytics');
    await L.caption(page, 'Vikram (Sales Head): funnel, sources, campaigns, first response, pipeline, bookings, collections', 2600);
    await page.mouse.wheel(0, 700);
    await L.caption(page, 'Sources and campaigns with conversion', 2000);
    await page.mouse.wheel(0, 700);
    await L.caption(page, 'First response times against the SLA, open pipeline by stage', 2000);
    await page.mouse.wheel(0, 900);
    await L.caption(page, 'Bookings, discounts, site visits and the team table', 2000);

    await L.nav(page, 'Likely to book');
    await L.caption(page, 'Likely to book: a model trained on the company\'s own past leads', 2200);
    const train = page.getByRole('button', { name: /train/i }).first();
    if (await L.shows(train, 3000)) {
      await train.click();
      await page.waitForTimeout(2000);
      await L.caption(page, 'A new company needs history first: 50 past leads and 5 bookings', 2600);
    }

    await L.nav(page, 'Assistant');
    await L.caption(page, 'AI assistant: answers only from read-only tools with the same permissions and data scope', 2600);
    const box = page.locator('#question');
    const ask = page.getByRole('button', { name: /^Ask/ });
    // Ask stays disabled until a question is typed, so type first, then check.
    await box.fill('How many leads came in this week, from which sources, and which project has the most?').catch(() => undefined);
    if (await ask.isDisabled().catch(() => true)) {
      await L.caption(page, 'The language model is not connected on this server', 2200);
      await L.issue(run, { severity: 'Info', title: 'Assistant not connected in this environment', step: 'Assistant', detail: 'LLM_PROVIDER is none here; the assistant shows as not connected.' });
    } else {
      await ask.click();
      const answered = await L.shows(page.getByText(/AI-generated|Data used/i), 170000);
      if (answered) {
        await L.caption(page, 'Answer marked AI-generated, with the data it used and links to the leads named', 3200);
      } else {
        await L.issue(run, { severity: 'Medium', title: 'Assistant did not answer within 3 minutes', step: 'Assistant question', detail: 'The local model took too long or failed to answer a simple question about this week\'s leads.' });
      }
      await page.mouse.wheel(0, 800);
      await L.caption(page, 'Every question is audited with the tools it used', 1800);
    }
  } catch (e) {
    await L.issue(run, { severity: 'Blocker', title: `Flow stopped: ${e.message.split('\n')[0]}`, step: 'see video', detail: e.stack });
    process.exitCode = 1;
  } finally {
    await L.finish(run);
  }
})();
