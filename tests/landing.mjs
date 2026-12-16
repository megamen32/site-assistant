import assert from 'node:assert/strict';

export async function checkLanding(browser, base) {
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('response', (res) => {
    if (!res.ok() && res.status() !== 304) errors.push(`${res.status()} ${res.url()}`);
  });
  try {
    const response = await page.goto(`${base}/landing`);
    assert.equal(response.status(), 200, 'public landing page');
    await page.locator('h1').waitFor();
    const moving = () =>
      page.evaluate(() => document.getAnimations().some((a) => a.playState === 'running'));
    assert.ok(await moving(), 'the opening illustration animates');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.ready)));
    assert.ok(!(await moving()), 'reduced motion stops animation');
    const examples = page.getByRole('button', { pressed: false });
    await examples.first().focus();
    await page.keyboard.press('Enter');
    const report = page.getByRole('status');
    assert.match(await report.innerText(), /доступ/i);
    await examples.last().click();
    assert.match(await report.innerText(), /отмен/i);
    await examples.first().click();
    assert.match(await report.innerText(), /скачивание/i);
    for (const width of [1440, 768, 360]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `horizontal overflow on ${width}px`,
      );
    }
    assert.deepEqual(errors, []);
    await page
      .getByRole('link', { name: /Попробовать помощника/i })
      .last()
      .click();
    await page.waitForURL(`${base}/`);
    await page.locator('#sample').waitFor();
  } finally {
    await page.close();
  }
}
