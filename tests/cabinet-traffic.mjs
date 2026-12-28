import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

export async function checkTraffic(base, hits, sql) {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const cabinet = async (value) => {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      await page.context().addCookies([{ url: base, name: 'sa_session', value }]);
      await page.goto(base + '/admin');
      return page;
    };
    const owner = await cabinet('owner');
    await owner.click('#new');
    const id = await owner.inputValue('#project');
    assert.match(id, /^[a-f0-9-]+$/);
    await owner.fill('[name=origin]', 'shop.invalid');
    await owner.click('#enable-traffic');
    await owner.locator('#binding').filter({ hasText: 'подключена' }).waitFor();
    const snippet = (await owner.innerText('#snippet')).replace(base, 'https://shop.invalid');
    const report = (page, hasText) => page.locator('#visits').filter({ hasText }).waitFor();
    await report(owner, 'Нет данных');
    const shop = await browser.newPage();
    await shop.route('**/*', async (route) => {
      const req = route.request();
      if (req.isNavigationRequest())
        return route.fulfill({ contentType: 'text/html', body: `<body>${snippet}` });
      if (req.url().startsWith('https://shop.invalid/v1'))
        return route.fulfill({
          response: await route.fetch({ url: base + new URL(req.url()).pathname }),
        });
      if (req.url() === 'https://rybbit.bezrabotnyi.com/api/track') {
        const hit = req.postDataJSON();
        if (hit.type === 'pageview') hits.push(hit);
        return route.fulfill({ json: {}, headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      return route.abort();
    });
    const visit = () =>
      shop.goto('https://shop.invalid/help', {
        referer: 'https://source.invalid/',
        waitUntil: 'networkidle',
      });
    await visit();
    assert.deepEqual(
      hits.map((h) => h.site_id),
      ['abcdef012346'],
    );
    await owner.click('#refresh');
    await report(owner, 'Просмотры: 1');
    await report(owner, 'source.invalid');
    await report(owner, '/help');
    const late = Promise.withResolvers();
    const traffic = `**/${id}/traffic?*`;
    await owner.route(
      traffic,
      async (route) => {
        await late.promise;
        await route.fulfill({ json: { status: 'empty' } });
      },
      { times: 1 },
    );
    const request = owner.waitForRequest(traffic);
    await owner.selectOption('#days', '1');
    const params = new URL((await request).url()).searchParams;
    assert.equal(params.get('from'), params.get('to'));
    await owner.selectOption('#project', 'demo');
    assert.doesNotMatch(await owner.innerText('#visits'), /help/);
    await report(owner, 'Нет данных');
    await owner.selectOption('#project', id);
    await report(owner, '/help');
    const delivered = owner.waitForResponse(traffic);
    late.resolve();
    await (await delivered).finished();
    await owner.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.match(await owner.innerText('#visits'), /help/);
    for (const [status, message] of [
      [403, 'Доступ запрещён'],
      [503, 'недоступна'],
    ]) {
      await owner.route(traffic, (r) => r.fulfill({ status }), { times: 1 });
      await owner.click('#refresh');
      await report(owner, message);
      await owner.click('#refresh');
      await report(owner, '/help');
    }
    sql(
      `INSERT INTO viewers(project,expires) VALUES ('${id}',9999999999); INSERT INTO viewer_sessions SELECT sha256('viewer'::bytea),9999999999,id FROM viewers WHERE project='${id}'`,
    );
    const guest = await cabinet('viewer');
    await report(guest, '/help');
    assert.ok(await guest.isHidden('#enable-traffic'));
    assert.ok(await guest.isHidden('#connect-traffic'));
    await owner.uncheck('[name=analytics]');
    await owner.click('#settings .primary');
    await report(owner, 'отключена');
    await visit();
    assert.equal(hits.length, 1);
    console.log(
      'Chrome: shop.invalid /help, one view, source.invalid; guest, switch, recovery and opt-out passed',
    );
  } finally {
    await browser.close();
  }
}
