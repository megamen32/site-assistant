import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await lines.next()).value);
const script = await receive();
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
  chromiumSandbox: process.env.CI !== 'true',
});
try {
  const page = await browser.newPage();
  await page.route('https://probe.invalid/**', async (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case '/':
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<label><input type="checkbox">Доставка</label>
            <script src="/v1.js" data-project="demo"></script>`,
        });
      case '/v1.js':
        return route.fulfill({ contentType: 'text/javascript', body: script });
      case '/v1/demo/config':
        return route.fulfill({
          json: { name: 'QA', steps: 2, analytics: false, confirm: true },
        });
      case '/v1/demo/plan':
        console.log(request.postData());
        return route.fulfill({ json: await receive() });
      default:
        return route.abort();
    }
  });
  await page.goto('https://probe.invalid/');
  const box = page.getByRole('checkbox', { name: 'Доставка' });
  assert.equal(await box.isChecked(), false);
  await page.click('#launcher');
  await page.fill('#goal', 'Включи доставку');
  await page.click('#send');
  await page.waitForSelector('#send:enabled', { timeout: 120000 });
  assert.equal(await page.innerText('#status'), 'Проверено');
  assert.equal(await box.isChecked(), true);
  console.log(JSON.stringify({ checked: await box.isChecked() }));
} finally {
  await browser.close();
}
