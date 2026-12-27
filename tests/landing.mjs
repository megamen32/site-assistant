import assert from 'node:assert/strict';

export async function checkLanding(browser, base) {
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  page.setDefaultTimeout(5000);
  const errors = [];
  const plans = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/plan')) plans.push(req.postDataJSON());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('response', (res) => {
    if (!res.ok() && res.status() !== 304) errors.push(`${res.status()} ${res.url()}`);
  });
  try {
    const response = await page.goto(`${base}/landing`);
    assert.equal(response.status(), 200, 'public landing page');
    await page.locator('h1').waitFor();
    assert.equal(await page.locator('header a[href="/admin"]').count(), 1);
    const preview = page.frameLocator('#report-preview');
    await preview.locator('#outcomes svg').waitFor();
    assert.match(await preview.locator('#funnel').innerText(), /Сайт подтвердил/);
    assert.equal(await preview.locator('form').count(), 0);
    await page.locator('#example [role=tab]').nth(1).click();
    assert.equal(await page.locator('#story').getAttribute('aria-labelledby'), 'tab-1');
    assert.equal(await page.locator('#example .scene').getAttribute('data-step'), '1');
    await page.locator('#example [data-move=next]').click();
    assert.equal(await page.locator('#example .scene').getAttribute('data-step'), '2');
    const moving = () =>
      page.evaluate(() => document.getAnimations().some((a) => a.playState === 'running'));
    assert.ok(await moving(), 'the opening illustration animates');
    const trial = page.frameLocator('#trial');
    await page.locator('header .demo').click();
    await trial.locator('#pointer').waitFor({ state: 'visible', timeout: 9000 });
    await trial.locator('#replay').click();
    await trial.getByText('Готово · заполнены три поля').waitFor({ timeout: 9000 });
    assert.equal(await trial.locator('#title').inputValue(), 'Продажа CRM');
    assert.equal(await trial.locator('#level').inputValue(), 'Средняя');
    assert.ok(await trial.locator('#criterion').isChecked());
    assert.equal(plans.length, 0, 'preview does not invoke a model');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.ready)));
    assert.ok(!(await moving()), 'reduced motion stops animation');
    await trial.locator('#replay').click();
    assert.ok(await trial.locator('#pointer').isHidden());
    assert.ok(await trial.locator('#criterion').isChecked());
    const examples = page.locator('.choices').getByRole('button', { pressed: false });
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
      assert.ok(
        await trial
          .locator('body')
          .evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      );
    }
    const pending = `sa:${base}:demo:resume`;
    await page.evaluate((key) => sessionStorage.setItem(key, 'other page'), pending);
    await trial.locator('#live').click();
    await trial.locator('#goal').waitFor();
    assert.equal(await trial.locator('#title').inputValue(), '');
    assert.equal(await trial.locator('#criterion').isChecked(), false);
    assert.match(await trial.locator('#goal').inputValue(), /Продажа CRM/);
    assert.equal(plans.length, 0);
    await trial.locator('#goal').fill('Назови сценарий «Продление». Больше ничего не меняй.');
    await trial.locator('#send').click();
    await trial.locator('#yes:visible').click();
    await trial.getByText('Проверено', { exact: true }).waitFor({ timeout: 115000 });
    assert.equal(await trial.locator('#title').inputValue(), 'Продление');
    assert.equal(plans.length, 1);
    assert.equal(plans[0].nodes.length, 3);
    assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), pending), 'other page');
    await page.evaluate((key) => sessionStorage.removeItem(key), pending);
    assert.ok(
      await trial
        .locator('body')
        .evaluate(
          () =>
            document.documentElement.scrollHeight <= innerHeight + 1 &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
    );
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
