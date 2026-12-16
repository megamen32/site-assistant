import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { checkLanding } from './landing.mjs';

const listen = async (handler) => {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
};
const prompts = [];
const provider = await listen(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { messages, model } = JSON.parse(body);
  const q = JSON.parse(messages[1].content);
  const trial = q.controls.some((n) => n.name === 'Название сценария');
  if (!trial) prompts.push({ model, ...q });
  const step = (name, value) => ({ id: q.controls.find((n) => n.name === name)?.id, value });
  const plan = trial
    ? { steps: [step('Название сценария', 'Продление')] }
    : q.mode === 'explain'
      ? { message: 'Выберите «Город».' }
      : q.request === 'next' && !q.completed.length
        ? { steps: [step('Далее')], more: true }
        : q.request === 'submit'
          ? { steps: [step('Записать')] }
          : q.request === 'flag'
            ? { steps: [step('Доставка', true)] }
            : q.request === 'clear'
              ? { steps: [step('Город', '')] }
              : { steps: [step('Город', 'Казань')] };
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(plan) } }],
      usage: { prompt_tokens: 120, completion_tokens: 10 },
    }),
  );
});
let snippet = '',
  writes = 0;
const site = await listen((req, res) => {
  if (req.method === 'POST') writes++;
  res.setHeader('content-type', 'text/html;charset=utf-8');
  res.end(`<!doctype html><body data-sa-id="${req.url === '/' ? 'start' : 'address'}">
    <a href="/address" data-sa-id="next">Далее</a>
    <form method="POST"><input aria-label="Город" data-sa-id="city" value="test-value">
    <input type="password" aria-label="test-private">
    <input data-sa-private aria-label="test-secret">
    <label><input type="checkbox" data-sa-id="shipping">Доставка</label>
    <button>Записать</button></form>${snippet}</body>`);
});
const token = crypto.randomUUID();
const service = spawn(process.env.BIN || 'target/debug/site-assistant', [], {
  env: {
    ...process.env,
    LISTEN: '127.0.0.1:0',
    SITE_ORIGIN: 'https://demo.invalid',
    DB_PATH: ':memory:',
    ADMIN_TOKEN: token,
    PROVIDERS: JSON.stringify(
      ['first', 'second'].map((model) => ({
        model,
        url: provider.origin,
        input: 1000,
        output: 2000,
      })),
    ),
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser;
try {
  const [chunk] = await once(service.stdout, 'data');
  const base = 'http://' + chunk.toString().trim().split(' ').at(-1);
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    chromiumSandbox: process.env.CI !== 'true',
  });
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const { projects } = await (await fetch(`${base}/admin/projects`, { headers })).json();
  const demo = await fetch(`${base}/admin/projects/demo`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...projects.demo, origin: base }),
  });
  assert.ok(demo.ok);
  await checkLanding(browser, base);
  const owner = await browser.newPage();
  owner.setDefaultTimeout(5000);
  await owner.goto(base + '/admin');
  assert.equal((await fetch(base + '/admin/projects')).status, 403);
  await owner.fill('#key', token);
  await owner.click('#login button');
  await owner.click('#new');
  const id = await owner.inputValue('#project');
  await owner.fill('[name=origin]', site.origin);
  await owner.selectOption('#models', 'second');
  await owner.check('[name=enabled]');
  await owner.check('[name=analytics]');
  const save = async () => {
    await owner.click('#settings button');
    await owner.getByText('Сохранено', { exact: true }).waitFor();
  };
  await save();
  snippet = await owner.innerText('#snippet');
  assert.ok(snippet.includes(`data-project="${id}"`));
  const wrong = await fetch(`${base}/v1/${id}/config`, {
    method: 'POST',
    headers: { Origin: base },
  });
  assert.equal(wrong.status, 403);
  const p = await browser.newPage();
  p.setDefaultTimeout(6000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(site.origin);
  await p.locator('#launcher').waitFor();
  const check = p.locator('[data-sa-id=shipping]'),
    city = p.locator('[data-sa-id=city]');
  const widget = p.locator('site-assistant-widget');
  const sent = [];
  p.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/events')) sent.push(...req.postDataJSON());
  });
  // Withdraw while the first click is queued, then click once more while opted out.
  await widget.evaluate((el) => {
    el.addEventListener(
      'site-assistant:event',
      () => el.dispatchEvent(new CustomEvent('site-assistant:consent', { detail: false })),
      { once: true },
    );
  });
  await check.click();
  await check.click();
  await widget.evaluate((el) =>
    el.dispatchEvent(new CustomEvent('site-assistant:consent', { detail: true })),
  );
  await p.click('[data-sa-private]');
  await p.click('[type=password]');
  const delivered = p.waitForResponse((r) => r.url().endsWith('/events') && sent.length >= 2);
  await check.click();
  await check.click();
  await delivered;
  assert.deepEqual(
    sent.map((e) => e.target),
    ['shipping', 'shipping'],
  );
  assert.equal(prompts.length, 0);
  await p.click('#launcher');
  const ask = async (goal, mode = 'do') => {
    await p.selectOption('#mode', mode);
    await p.fill('#goal', goal);
    await p.click('#send');
  };
  const finished = () => p.waitForSelector('#send:enabled');
  await check.evaluate((el) => {
    const cover = document.createElement('div');
    const box = el.getBoundingClientRect();
    cover.id = 'overlay';
    cover.style.cssText = `position:fixed;left:${box.left}px;top:${box.top}px;width:32px;height:32px;z-index:10;background:white`;
    document.body.append(cover);
  });
  await ask('flag');
  await finished();
  assert.equal(await check.isChecked(), false, 'must not click through an overlay');
  assert.equal(await p.innerText('#status'), 'Остановлено');
  await p.locator('#overlay').evaluate((el) => el.remove());
  await ask('flag');
  await finished();
  assert.ok(await check.isChecked());
  assert.equal(await p.innerText('#status'), 'Проверено');
  assert.equal(prompts[0].model, 'second');
  assert.doesNotMatch(JSON.stringify(prompts), /test-(value|private|secret)/);
  await ask('city', 'explain');
  await finished();
  assert.equal(await city.inputValue(), 'test-value');
  await ask('clear');
  await p.locator('#send:enabled, #question:visible').first().waitFor();
  assert.equal(await city.inputValue(), 'test-value');
  await p.click('#stop');
  await ask('city', 'show');
  await p.locator('#prompt').waitFor();
  assert.equal(await city.inputValue(), 'test-value');
  await city.fill('Казань');
  await finished();
  assert.equal(await p.innerText('#status'), 'Проверено');
  await ask('submit');
  await p.locator('#yes').waitFor();
  await p.click('#stop');
  assert.equal(writes, 0);
  await ask('submit');
  await p.locator('#yes').waitFor();
  await city.click();
  await finished();
  assert.match(await p.innerText('#status'), /Управление у вас/);
  assert.equal(writes, 0);
  await ask('next');
  await p.click('#yes');
  await p.waitForURL(site.origin + '/address');
  await p.click('#yes');
  await p.waitForFunction(() => document.querySelector('[data-sa-id=city]').value === 'Казань');
  await finished();
  assert.deepEqual(prompts.at(-1).completed, ['Далее']);
  await owner.click('#refresh');
  await owner.locator('#events table').waitFor();
  const rows = await owner.locator('#events tr').allInnerTexts();
  assert.ok(
    rows.some((s) => s.includes('Человек\tКлик\tstart\tshipping\t2')),
    rows,
  );
  assert.ok(
    rows.some((s) => s.includes('Агент\tКлик\tstart\tshipping\t1')),
    rows,
  );
  assert.ok((await owner.innerText('#total')).includes(String(prompts.length * 130)));
  const before = prompts.length;
  await owner.fill('[name=per_task]', '10');
  await save();
  await ask('flag');
  await finished();
  assert.equal(prompts.length, before);
  assert.match(await p.innerText('#feed'), /лимит/);
  await owner.uncheck('[name=enabled]');
  await save();
  const disabled = p.waitForResponse((r) => r.url().endsWith('/config'));
  await p.reload();
  assert.equal((await disabled).status(), 403);
  await city.fill('Самостоятельно');
  assert.equal(await city.inputValue(), 'Самостоятельно');
  assert.deepEqual(errors, []);
  assert.equal(writes, 0);
  console.log(
    'PASS: new project, one cross-origin tag, second profile, privacy, three modes, stop, takeover, navigation, attribution, budget and disable',
  );
} finally {
  await browser?.close();
  service.kill();
  site.close();
  provider.close();
}
