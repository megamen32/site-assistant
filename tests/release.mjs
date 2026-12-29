// Real release assets and config, isolated page and synthetic model. Never submit a customer form.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';

if (process.argv.includes('--cabinet')) {
  assert.ok(!process.env.SITE, 'Cabinet writes require disposable local servers; unset SITE');
  for (const suite of ['installation', 'rybbit-api']) {
    execFileSync('bash', ['tools/test-pg.sh', process.execPath, `tests/${suite}.mjs`], {
      stdio: 'inherit',
    });
  }
  process.exit(0);
}

const base = process.env.SITE || 'https://site-assistant.bezrabotnyi.com';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
  chromiumSandbox: true,
});
try {
  const p = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  // Keep public acceptance read-only. The widget needs its exact project config,
  // while analytics, plans, customer submissions and inference stay synthetic or blocked.
  const readonlyConfigUrls = new Set([
    new URL('/v1/gearhub-dev/config', base).href,
    new URL('/v1/gearhub/config', base).href,
  ]);
  await p.context().route('**/*', (route) => {
    const request = route.request();
    const allowed =
      ['GET', 'HEAD', 'OPTIONS'].includes(request.method()) ||
      (request.method() === 'POST' && readonlyConfigUrls.has(request.url()));
    return allowed ? route.continue() : route.abort();
  });
  p.setDefaultTimeout(9000);
  const errors = [];
  const adminRequests = [];
  p.on('request', (r) => {
    if (r.url().startsWith(base + '/admin/')) adminRequests.push(r.url());
  });
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base + '/');
  await p.locator('#lens').waitFor();
  await p.goto(base + '/landing#practice');
  assert.equal(p.url(), base + '/#practice');
  await p.goto(base + '/landing2');
  await p.locator('#example .scene.live').waitFor();
  assert.ok(p.url().includes('/#example'));
  for (const width of [320, 390, 820, 1440]) {
    await p.setViewportSize({ width, height: 860 });
    await p.locator('#tab-1').click();
    await p.locator('#example [data-move=next]').click();
    assert.equal(await p.locator('.scene').getAttribute('data-step'), '2');
    const report = p.frameLocator('#report-preview');
    await report.locator('#outcomes svg').waitFor();
    assert.ok(
      await report
        .locator('body')
        .evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `report overflow at ${width}`,
    );
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `overflow at ${width}`,
    );
  }
  assert.deepEqual(adminRequests, []);
  await p.locator('header a[href="/admin"]').click();
  await p.locator('#login:visible').waitFor();
  await p.locator('#login a.brand').click();
  await p.locator('#lens').waitFor();
  console.log('PASS: landing, illustration, login and return');
  if (!base.startsWith('https:')) {
    for (const name of ['dev.js', 'dev-agent.js', 'dev-markdown.js', 'v1.js', 'agent.js']) {
      const r = await fetch(`${base}/${name}`);
      assert.equal(r.status, 200, name);
      assert.ok((await r.text()).length > 1000);
    }
    console.log('PASS: canary scripts');
  } else {
    await p.setViewportSize({ width: 390, height: 844 });
    await p.route('**/events', (route) => route.fulfill({ status: 204 }));
    let calls = 0;
    const prices = [];
    await p.route('**/chat/completions', (route) => {
      const { model, messages } = route.request().postDataJSON();
      const first = messages.at(-1).role === 'user';
      if (first) prices.push(messages[0].content.includes('7 620 ₽'));
      calls++;
      const message = first
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'test',
                type: 'function',
                function: { name: 'browser_click', arguments: '{"id":1}' },
              },
            ],
          }
        : { role: 'assistant', content: 'Готово' };
      return route.fulfill({
        json: {
          model,
          choices: [{ index: 0, message, finish_reason: first ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
        },
      });
    });
    for (const channel of ['dev', 'prod']) {
      const origin = 'https://gearhub.bezrabotnyi.com';
      const path = `${origin}/?sa=${channel}`;
      await p.goto(path);
      await p.locator('#launcher').waitFor();
      const src = await p
        .locator('script[data-dev-project][src$="widget.js"]')
        .first()
        .getAttribute('src')
        .catch(() => null);
      assert.equal(src, base + '/widget.js');
      assert.ok(
        await p.evaluate(
          (url) => performance.getEntriesByName(url).length > 0,
          base + (channel === 'dev' ? '/dev.js' : '/v1.js'),
        ),
      );
      const tag = await p
        .locator('script[data-dev-project][src$="widget.js"]')
        .first()
        .evaluate((el) => el.outerHTML);
      await p.route(path, (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><meta name="viewport" content="width=device-width"><button style="position:fixed;right:90px;bottom:100px" onclick="window.count=(window.count||0)+1">Тест</button><article>${'Описание. '.repeat(400)}<p style="opacity:0;margin-top:110vh">Разовый визит — 7 620 ₽</p></article>${tag}`,
        }),
      );
      await p.goto(path);
      await p.click('#launcher');
      await p.click('#full');
      await p.selectOption('#mode', channel === 'dev' ? 'show' : 'do');
      await p.fill('#goal', 'Нажми Тест');
      await p.click('#send');
      if (channel === 'dev') {
        await p.locator('#question').waitFor();
        assert.equal(await p.evaluate(() => window.count), undefined);
        assert.equal(
          await p.locator('body > button').evaluate((el) => getComputedStyle(el).outlineStyle),
          'solid',
        );
        await p.click('body > button');
      }
      await p.waitForSelector('#send:enabled');
      assert.equal(await p.evaluate(() => window.count), 1, await p.innerText('#feed'));
      console.log('PASS:', channel, 'one click');
    }
    assert.equal(calls, 4);
    assert.deepEqual(prices, [true, true]);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
