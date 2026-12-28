import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

import { readFile } from 'node:fs/promises';

const manifest = await readFile('target/debug/site-assistant.d', 'utf8');
const out = manifest.match(/(\S+)\/v1\.js\b/)[1];
const browser = await chromium.launch({ channel: 'chrome' });
const ids = { prod: 'a123456789ab', dev: 'b123456789ab' };
const tag = '<script src="/widget.js" data-project="prod" data-dev-project="dev"></script>';
async function check(mode, expected, channel = 'prod') {
  const page = await browser.newPage();
  const hits = [];
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.href === 'https://rybbit.bezrabotnyi.com/api/track') {
      hits.push([req.headers().referer, req.postDataJSON()]);
      return route.fulfill({ json: {}, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    if (url.hostname !== 'shop.test') return route.abort();
    if (req.isNavigationRequest()) {
      if (mode === 'landing')
        return url.pathname.startsWith('/landing/')
          ? route.abort()
          : route.fulfill({ path: 'web/landing.html' });
      const prefix = mode === 'existing' ? '<script data-site-id="existing"></script>' : '';
      const body =
        mode === 'preview' && url.pathname !== '/frame' ? '<iframe src="/frame"></iframe>' : tag;
      return route.fulfill({
        contentType: 'text/html',
        body: `<body><input value="PRIVATE">${prefix}${body}`,
      });
    }
    if (url.pathname.endsWith('/config')) {
      const project = url.pathname.split('/')[2];
      return route.fulfill({
        json: {
          name: 'PRIVATE',
          steps: 4,
          confirm: true,
          analytics: mode !== 'disabled',
          rybbit: mode === 'missing' ? undefined : project === 'demo' ? ids.prod : ids[project],
        },
      });
    }
    if (url.pathname === '/landing.js') return route.fulfill({ path: `${out}/landing.js` });
    if (['/widget.js', '/dev.js', '/v1.js'].includes(url.pathname))
      return route.fulfill({
        path: `${out}/${url.pathname === '/widget.js' ? 'loader' : 'v1'}.js`,
      });
    return route.abort();
  });
  await page.goto(`https://shop.test/orders/123?sa=${channel}&q=PRIVATE#PRIVATE`, {
    waitUntil: 'networkidle',
  });
  const frame = mode === 'preview' ? page.frames()[1] : page.mainFrame();
  if (mode !== 'landing')
    await frame.locator('site-assistant-widget #goal').waitFor({ state: 'attached' });
  async function verify(label, paths) {
    await page.waitForLoadState('networkidle');
    assert.deepEqual(
      hits.map(([, e]) => e.pathname),
      paths,
    );
    for (const [referer, e] of hits) {
      assert.equal(referer, undefined);
      assert.equal(e.site_id, ids[channel]);
      assert.equal(e.hostname, 'shop.test');
      assert.equal(e.type, 'pageview');
      assert.doesNotMatch(JSON.stringify(e), /PRIVATE|123\?|#|\?/);
    }
    console.log(label, hits.length, paths);
    hits.length = 0;
  }
  await verify(mode, expected ? ['/orders/_'] : []);
  if (mode === 'load') {
    const move = async (path, consent) => {
      await page.evaluate(
        ([path, consent]) => {
          if (consent !== undefined)
            document
              .querySelector('site-assistant-widget')
              .dispatchEvent(new CustomEvent('site-assistant:consent', { detail: consent }));
          history.pushState({}, '', path);
        },
        [path, consent],
      );
      await page.waitForTimeout(100);
    };
    await move('/users/name@host/%20?q=PRIVATE#PRIVATE');
    await verify('navigation', ['/users/_/_']);
    await page.evaluate(() =>
      document.head.append(document.querySelector('script[data-project]').cloneNode()),
    );
    await move('?PRIVATE');
    await verify('repeat', []);
    await move('/off', false);
    await verify('opt-out', []);
    await move('/off', true);
    await verify('re-enable', ['/off']);
    await move('/back/55');
    await verify('resumed navigation', ['/back/_']);
  }
  await page.close();
}
try {
  await check('load', true);
  await check('dev', true, 'dev');
  await check('landing', true);
  for (const mode of ['disabled', 'missing', 'existing', 'preview']) await check(mode, false);
} finally {
  await browser.close();
}
