import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const url = process.env.SITE || 'http://127.0.0.1:37878';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
  chromiumSandbox: true,
});
try {
  const p = await browser.newPage({ viewport: { width: 1360, height: 880 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(new URL('/demo', url).href);
  await p.locator('#criterion').click();
  await p.locator('#criterion').click();
  await p.locator('#launcher').waitFor();
  await p.locator('#sample').click();
  const recorded = p
    .waitForResponse(
      (r) => r.url().endsWith('/events') && r.request().postData()?.includes('"verified"'),
      { timeout: 115000 },
    )
    .then(
      (r) => r.ok(),
      () => false,
    );
  const started = Date.now();
  await p.getByRole('button', { name: 'Отправить' }).click();
  await p.locator('#send:enabled, #question:visible').first().waitFor({ timeout: 115000 });
  assert.equal(
    await p.locator('#status').innerText(),
    'Проверено',
    await p.locator('#feed').innerText(),
  );
  assert.equal(await p.locator('#title').inputValue(), 'Продажа CRM');
  assert.equal(await p.locator('#level').inputValue(), 'Средняя');
  assert.ok(await p.locator('#criterion').isChecked());
  assert.equal(await p.locator('#receipt').textContent(), '');
  assert.ok(await recorded, 'verified event was not accepted');
  assert.ok(
    await p.evaluate(() => {
      const cursor = document[Symbol.for('bezbrowser.actionCursor')];
      return ['title', 'level', 'criterion'].some((id) => {
        const box = document.getElementById(id).getBoundingClientRect();
        return (
          cursor?.host.isConnected &&
          cursor.x >= box.left &&
          cursor.x <= box.right &&
          cursor.y >= box.top &&
          cursor.y <= box.bottom
        );
      });
    }),
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS: natural language → real form, level, checked criterion, cursor, no submit',
    Date.now() - started,
    'ms',
    await p.locator('#usage').innerText(),
  );
  await p.fill('#goal', 'Сохрани черновик');
  await p.click('#send');
  await p.locator('#send:enabled, #question:visible').first().waitFor({ timeout: 115000 });
  assert.equal(await p.locator('#title').inputValue(), 'Продажа CRM');
  assert.match(await p.locator('#prompt').innerText(), /Сохранить черновик/);
  assert.equal(await p.locator('#receipt').textContent(), '');
  await p.click('#stop');
  assert.equal(await p.locator('#receipt').textContent(), '');
  console.log('PASS: save requires approval; cancelling preserves edits');
} finally {
  await browser.close();
}
