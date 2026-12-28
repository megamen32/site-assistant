import assert from 'node:assert/strict';

const trace = Array.from({ length: 12 }, (_, at) => ({
  at: 1767225600 + at * 86400,
  input: 10,
  output: 2,
  status: 200,
  outcome: at < 8 ? 'verified' : at < 10 ? 'failed' : null,
  task: `task-${at}`,
  ms: 10,
  messages: 1,
  images: 0,
  tools: [],
  requested: [],
}));

export async function checkNavigation(browser, base) {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    let readonly = false;
    const projects = {
      empty: { origin: 'https://empty.invalid' },
      full: {
        origin: 'https://full.invalid',
        name: 'Помощник',
        monthly: 1000,
        per_task: 100,
        steps: 5,
        request_kib: 64,
        enabled: true,
      },
    };
    const late = Promise.withResolvers();
    await page.route('**/admin/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/admin/projects')
        return route.fulfill({ json: { projects, models: [{ model: 'fixture' }], readonly } });
      if (path === '/admin/agents') return route.fulfill({ json: { keys: [], log: [] } });
      if (!path.startsWith('/admin/projects/')) return route.fulfill({ json: [] });
      const full = path.endsWith('/full');
      if (full) await late.promise;
      const usage = trace.map((_, at) => ({
        day: `2026-01-${String(at + 1).padStart(2, '0')}`,
        model: 'fixture',
        tasks: 1,
        input: 10,
        output: 2,
        pending: 0,
        budget_used: 12,
        micro_usd: 1,
      }));
      const events = trace.map(({ task }) => ({
        author: 'human',
        kind: 'click',
        screen: 'demo',
        target: task,
        count: 1,
        visits: 1,
      }));
      await route.fulfill({
        json: full ? { trace, usage, events } : { trace: [], usage: [], events: [] },
      });
    });
    const nav = page.locator('.side nav');
    const destinations = {
      overview: ['Обзор', '#visits'],
      tasks: ['Задачи', '#tasklist'],
      spend: ['Расход', '#usage'],
      actions: ['Действия', 'h2'],
      trace: ['Транскрипты', '#trace-list'],
      setup: ['Настройки', '#settings'],
      access: ['Доступ', '.panel'],
    };
    const check = async (id) => {
      const [label, content] = destinations[id];
      assert.equal(
        await nav.getByRole('link', { name: label, exact: true }).getAttribute('href'),
        '#' + id,
      );
      assert.ok(await page.locator(`#${id} ${content}`).count(), `${label}: missing ${content}`);
      await page.waitForFunction(
        (id) => {
          const active = document.querySelectorAll('.side nav [aria-current]');
          const heading = document.querySelector(id === 'overview' ? '#heading' : `#${id} h2`);
          const box = heading.getBoundingClientRect();
          return (
            location.hash === '#' + id &&
            active.length === 1 &&
            active[0].hash === location.hash &&
            document.querySelector('#heading').textContent === active[0].textContent &&
            heading.textContent.startsWith(active[0].textContent) &&
            box.top >= 0 &&
            box.bottom < 160 &&
            document.elementFromPoint(box.left + 2, box.top + 2) === heading
          );
        },
        id,
        { timeout: 2500 },
      );
      assert.equal(await nav.locator('[aria-current]').getAttribute('href'), '#' + id);
    };
    const click = async (id) => {
      await nav.locator(`[href="#${id}"]`).click();
      await check(id);
    };
    const reports = ['tasks', 'spend', 'actions', 'overview'];
    const all = Object.keys(destinations);
    await page.goto(base + '/admin');
    await nav.waitFor();
    assert.equal(await nav.locator('a:visible').count(), all.length);
    const capture = async (name) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, name);
      if (process.env.CABINET_SHOTS)
        await page.screenshot({
          animations: 'disabled',
          path: `${process.env.CABINET_SHOTS}/${name}-${width}.png`,
        });
    };
    await click('overview');
    assert.equal(await page.locator('#axis').count(), 1);
    await capture('empty');
    await nav.locator('[href="#tasks"]').press('Enter');
    await check('tasks');
    for (const id of all) {
      await click(id);
      await page.reload();
      await check(id);
    }
    await page.selectOption('#project', 'full');
    await click('spend');
    late.resolve();
    await page.waitForFunction(() => document.querySelector('#k-tasks').textContent === '12');
    await check('spend');
    for (const id of all) {
      await click(id);
      await capture(id);
    }
    assert.equal(await page.locator('#access .panel').count(), 2);
    await page.selectOption('#project', 'empty');
    assert.equal(await page.inputValue('[name="name"]'), '');
    await page.waitForFunction(() => document.querySelector('#k-tasks').textContent === '0');
    await click('tasks');
    await capture('empty-tasks');
    await page.selectOption('#project', 'full');
    for (const id of all) await click(id);
    await click('tasks');
    await click('tasks');
    await click('spend');
    await page.goBack();
    await check('tasks');
    await page.goForward();
    await check('spend');
    await page.reload();
    await check('spend');
    readonly = true;
    await page.goto(base + '/admin?guest#access');
    await check('overview');
    assert.equal(await nav.locator('a:visible').count(), reports.length);
    for (const id of reports) await click(id);
    await page.close();
  }
}
