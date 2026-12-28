import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import {
  checkCatalog,
  checkCorrection,
  checkDisconnect,
  checkMobileAction,
  requestedSteps,
} from './turns.mjs';
import { checkLanding } from './landing.mjs';
import { checkCabinet } from './cabinet-mcp.mjs';
import { checkNavigation } from './cabinet-navigation.mjs';
import { checkDev, checkFlags, checkSelection } from './diagnostics.mjs';
import { checkSharing, checkHistory } from './continuity.mjs';
import { travelPage, travelSteps, checkTravel } from './travel.mjs';
import { tracePage, traceSteps, checkTrace } from './trace.mjs';
import { checkMarkdown, markdownAnswer } from './markdown.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const listen = async (handler) => {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
};
const prompts = [];
const calls = [];
const provider = await listen(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(405).end();
  let body = '';
  for await (const chunk of req) body += chunk;
  const { messages, model, tools } = JSON.parse(body);
  if (model === 'local/test') {
    calls.push({ messages, tools, auth: req.headers.authorization });
    const goal = messages.at(-1).content;
    if (goal === 'Лимит поставщика') return res.writeHead(429).end();
    const steps = traceSteps(messages) ?? travelSteps(messages) ?? requestedSteps(messages);
    if (steps === 'READY')
      return res.setHeader('content-type', 'application/json').end(
        JSON.stringify({
          model,
          choices: [
            { index: 0, message: { role: 'assistant', content: 'Готово' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
        }),
      );
    const message = steps
      ? {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'one',
              type: 'function',
              function: {
                name: steps.name ?? 'act',
                arguments: JSON.stringify(steps.args ?? { steps }),
              },
            },
          ],
        }
      : {
          role: 'assistant',
          content: String(goal).startsWith('Сжми прежний диалог')
            ? 'Сводка прежнего диалога: страница прочитана несколько раз, цель прежняя, действий выполнено.'
            : messages.at(-1).role === 'tool'
              ? ''
              : goal === 'А теперь?'
                ? 'Уточните, какие варианты выбрать?'
                : markdownAnswer(goal),
          reasoning: 'internal-only',
        };
    res.setHeader('content-type', 'application/json');
    const prompt = Math.ceil(body.length / 4);
    res.end(
      JSON.stringify({
        model,
        choices: [{ index: 0, message, finish_reason: steps ? 'tool_calls' : 'stop' }],
        usage: {
          prompt_tokens: prompt,
          completion_tokens: 10,
          total_tokens: prompt + 10,
        },
      }),
    );
    return;
  }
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
  if (req.url.startsWith('/travel/')) return travelPage(req, res, snippet);
  if (req.url.startsWith('/trace/')) return tracePage(req, res, snippet);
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
const dev = await mkdtemp(join(tmpdir(), 'byok-'));
const binary = process.env.BIN || 'target/debug/site-assistant';
const database = process.env.SITE_ASSISTANT_POSTGRES_TEST_URL;
assert.ok(database, 'Run inside the disposable PostgreSQL test cluster');
const password = crypto.randomUUID().slice(0, 12);
execFileSync(binary, ['--set-password'], {
  env: { ...process.env, DATABASE_URL: database },
  input: password,
  timeout: 5000,
});
const service = spawn(binary, [], {
  env: {
    ...process.env,
    LISTEN: '127.0.0.1:0',
    SITE_ORIGIN: 'https://demo.invalid',
    DATABASE_URL: database,
    ADMIN_TOKEN: token,
    DEV_DIR: dev,
    TEST_PROVIDER_KEY: token,
    PROVIDERS: JSON.stringify(
      ['first', 'second', 'local/test'].map((model) => ({
        model,
        ...(model === 'local/test'
          ? {
              key_env: 'TEST_PROVIDER_KEY',
              agent_output: 1024,
              inputTypes: ['text', 'image'],
              context: 20000,
            }
          : {}),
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
  await checkNavigation(browser, base);
  const { projects } = await (await fetch(`${base}/admin/projects`, { headers })).json();
  const demo = await fetch(`${base}/admin/projects/demo`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...projects.demo, origin: base }),
  });
  assert.ok(demo.ok);
  for (const [devScript, bundled] of [
    ['dev.js', 'v1.js'],
    ['dev-agent.js', 'agent.js'],
    ['dev-markdown.js', 'markdown.js'],
  ]) {
    const r = await fetch(`${base}/${devScript}`);
    assert.equal(r.status, 200, devScript);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.ok((await r.text()) === (await (await fetch(`${base}/${bundled}`)).text()));
  }
  await checkLanding(browser, base);
  const owner = await browser.newPage();
  owner.setDefaultTimeout(5000);
  await owner.goto(base + '/admin');
  assert.equal((await fetch(base + '/admin/projects')).status, 403);
  await owner.fill('#username', 'admin');
  await owner.fill('#password', 'wrong');
  await owner.click('#login button');
  await owner.getByText('Неверный логин или пароль').waitFor();
  await owner.fill('#password', password);
  await owner.click('#login button');
  await owner.locator('#logout').waitFor();
  const saved = await owner.context().storageState();
  const cookie = saved.cookies.find((c) => c.name === 'sa_session');
  assert.ok(cookie?.httpOnly && cookie.expires > Date.now() / 1000 + 29 * 86400);
  assert.equal(cookie.sameSite, 'Strict');
  const reopened = await browser.newPage({ storageState: saved });
  await reopened.goto(base + '/admin');
  await reopened.click('#logout', { timeout: 5000 });
  await reopened.locator('#login:visible').waitFor({ timeout: 5000 });
  await reopened.close();
  await owner.reload();
  await owner.locator('#login:visible').waitFor();
  await owner.fill('#username', 'admin');
  await owner.fill('#password', password);
  await owner.click('#login button');
  const unsaved = [];
  owner.on('request', (r) => unsaved.push(r.url()));
  await owner.click('#new');
  const id = await owner.inputValue('#project');
  assert.match(await owner.innerText('#snippet'), /Сохраните/);
  assert.ok(await owner.isHidden('#copy-code'));
  assert.ok(!unsaved.some((url) => url.includes(id)), 'draft must not fetch project data');
  assert.equal(await owner.textContent('#notice'), '');
  assert.ok(await owner.isChecked('[name=enabled]'));
  await owner.fill('[name=origin]', 'Example.COM/');
  await owner.locator('[name=origin]').blur();
  assert.equal(await owner.inputValue('[name=origin]'), 'https://example.com');
  await owner.fill('[name=origin]', site.origin + '/');
  await owner.fill('[name=instructions]', 'я'.repeat(5000));
  assert.equal(await owner.inputValue('[name=request_kib]'), '1024');
  await owner.fill('[name=request_kib]', '96');
  await owner.selectOption('#models', 'second');
  await owner.check('[name=enabled]');
  await owner.check('[name=analytics]');
  assert.equal(await owner.locator('[name=rybbit]').count(), 0);
  const traffic = [];
  const p = await browser.newPage();
  await p.route('https://rybbit.bezrabotnyi.com/api/track', (route) => {
    traffic.push(route.request().postDataJSON());
    return route.fulfill({ json: {}, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  const save = async () => {
    await owner.click('#settings button.primary');
    await owner.getByText('Сохранено', { exact: true }).waitFor();
  };
  await save();
  const stored = await (await fetch(`${base}/admin/projects`, { headers })).json();
  assert.equal(stored.projects[id].instructions, 'я'.repeat(5000));
  // An existing installation keeps its tracker through ordinary settings edits.
  assert.ok(
    (
      await fetch(`${base}/admin/projects/${id}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...stored.projects[id], rybbit: 'a123456789ab' }),
      })
    ).ok,
  );
  await owner.reload();
  await owner.selectOption('#project', id);
  await owner.locator('#snippet').filter({ hasText: id }).waitFor();
  await checkCabinet(owner, base, id);
  await owner.fill('[name=instructions]', '');
  await save();
  snippet = await owner.innerText('#snippet');
  assert.ok(snippet.includes(`data-project="${id}"`));
  await owner.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await owner.bringToFront();
  await owner.click('#copy-code');
  assert.equal(await owner.evaluate(() => navigator.clipboard.readText()), snippet);
  assert.ok(
    await owner.locator('#outcomes').evaluate((box) => {
      const center = (s) => {
        const r = box.querySelector(s).getBoundingClientRect();
        return r.y + r.height / 2;
      };
      return Math.abs(center('svg') - center('.center')) < 1;
    }),
  );
  const wrong = await fetch(`${base}/v1/${id}/config`, {
    method: 'POST',
    headers: { Origin: base },
  });
  assert.equal(wrong.status, 403);
  const config = await fetch(`${base}/v1/${id}/config`, {
    method: 'POST',
    headers: { Origin: site.origin },
  });
  assert.equal((await config.json()).requestBytes, 96 * 1024);
  const large = (kib) =>
    fetch(`${base}/v1/${id}/chat/completions`, {
      method: 'POST',
      headers: { Origin: site.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: 'test',
        operation: 'test',
        model: 'not-the-project-model',
        messages: [{ role: 'user', content: 'a'.repeat(kib * 1024) }],
      }),
    });
  assert.equal((await large(77)).status, 400, 'over 64 KiB must reach project validation');
  assert.equal((await large(100)).status, 413, 'above the project limit must be refused');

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
  await p.locator('#yes:visible').click();
  await finished();
  assert.equal(await check.isChecked(), false, 'must not click through an overlay');
  assert.equal(await p.innerText('#status'), 'Остановлено');
  await p.selectOption('#feedback', 'blocked');
  await p.selectOption('#purpose', 'find');
  await p.locator('#overlay').evaluate((el) => el.remove());
  await ask('flag');
  await p.locator('#yes:visible').click();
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
  assert.match(await owner.innerText('#intents'), /Не нашёл нужное/);
  assert.match(await owner.innerText('#intents'), /Найти информацию/);
  assert.match(await owner.innerText('#intents'), /Поля проверены/);
  assert.match(await owner.innerText('#intents'), /Показать/);
  assert.ok(traffic.some((e) => e.type === 'pageview' && e.site_id === 'a123456789ab'));
  assert.ok(traffic.some((e) => e.event_name === 'assistant_verified'));
  assert.doesNotMatch(JSON.stringify(traffic), /flag|shipping|test-private|Казань|task|password/);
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
  for (const project of ['shop', 'shop-dev']) {
    const saved = await fetch(`${base}/admin/projects/${project}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...projects.demo,
        name: project,
        origin: site.origin,
        model: 'local/test',
        per_task: 400000,
      }),
    });
    assert.ok(saved.ok);
  }
  snippet = `<script src="${base}/widget.js" data-project="shop" data-dev-project="shop-dev"></script>`;
  const production = await fetch(base + '/v1.js').then((r) => r.text());
  await writeFile(join(dev, 'v1.js'), production + '\nwindow.devLoaded=true;');
  for (const name of ['agent.js', 'markdown.js'])
    await writeFile(join(dev, name), await fetch(base + '/' + name).then((r) => r.text()));
  const posted = [];
  p.on('request', (req) => {
    if (req.method() === 'POST') posted.push(req);
  });
  await p.goto(site.origin + '/?sa=dev');
  await p.click('#launcher');
  assert.equal(await p.evaluate(() => window.devLoaded), true);
  await p.evaluate(() =>
    document.body.insertAdjacentHTML(
      'beforeend',
      `<article>${'Описание услуги. '.repeat(220)}<p style="opacity:0; margin-top:110vh">Разовый визит — <strong>7 620 ₽</strong></p></article>
    <aside data-sa-private><b>private-note</b></aside><p hidden>hidden-note</p>
    <div contenteditable>edited-note</div><textarea hidden>draft-note</textarea>`,
    ),
  );
  await ask('Включи доставку');
  await p.locator('#yes:visible').click();
  await finished();
  assert.equal(await check.isChecked(), true, await p.innerText('#feed'));
  assert.equal(await p.innerText('#status'), 'Проверено', await p.innerText('#feed'));
  await checkDev(p);
  await ask('ты какая модель?');
  await finished();
  assert.match(await p.innerText('#feed'), /local\/test/);
  assert.equal(await check.isChecked(), true);
  assert.equal(calls.length, 3);
  assert.match(calls[0].messages[0].content, /7 620 ₽/);
  assert.doesNotMatch(
    JSON.stringify(calls[0].messages),
    /private-note|hidden-note|edited-note|draft-note/,
  );
  assert.equal(calls[0].tools[0].function.name, 'act');
  assert.equal(calls[1].messages.at(-1).role, 'tool');
  assert.ok(calls[2].messages.some((m) => m.role === 'tool'));
  assert.doesNotMatch(JSON.stringify(calls[2].messages), /internal-only/);
  assert.ok(calls.every((c) => c.auth === `Bearer ${token}`));
  assert.ok(
    posted.every(
      (r) =>
        r.url().includes('/shop-dev/') &&
        !r.headers().authorization &&
        !r.postData()?.includes(token),
    ),
  );
  assert.doesNotMatch(JSON.stringify(calls.map((c) => c.messages)), /test-(value|secret|private)/);
  const report = async (id) => (await fetch(`${base}/admin/projects/${id}`, { headers })).json();
  const spent = (await report('shop-dev')).usage[0].budget_used;
  assert.ok(spent > 0, 'Расход посчитан по фактическим токенам');
  await ask('Лимит поставщика');
  await finished();
  const usage = (await report('shop-dev')).usage[0];
  assert.equal(usage.pending, 0);
  assert.equal(usage.budget_used, spent);
  await ask('Некорректный инструмент');
  await finished();
  assert.equal(await p.innerText('#status'), 'Остановлено');
  assert.equal(calls.length, 6);
  assert.match(await p.locator('#diagnostics').textContent(), /429/);
  assert.deepEqual((await report('shop')).usage, []);
  await p.goto(site.origin);
  await p.locator('#launcher').waitFor();
  assert.equal(await p.evaluate(() => window.devLoaded), undefined);
  assert.equal(await p.locator('#launcher span').innerText(), 'shop');
  assert.equal(await p.locator('site-assistant-widget').count(), 1);
  await p.click('#launcher');
  assert.equal(await p.locator('#diagnostics:visible').count(), 0);
  await city.fill('');
  await p.route(
    '**/chat/completions',
    async (route) => {
      await p.locator('a').evaluate((el) => (el.textContent = 'Каталог загружен'));
      await route.continue();
    },
    { times: 1 },
  );
  await ask('Введи Казань');
  await p.locator('#yes:visible').click();
  await finished();
  assert.equal(await city.inputValue(), 'Казань');
  assert.match(calls.at(-1).messages[0].content, /Город/);
  await checkCatalog({ p, ask, finished, calls, site });
  await checkSelection({ p, ask, finished, calls });
  snippet = snippet.replace(
    '<script ',
    '<script data-settings="false" data-settings-time="true" data-diag-time="true" data-diag-images="false" data-analytics="off" ',
  );
  await checkFlags({ p, ask, finished, owner, site, report, posted });
  await checkMarkdown({ p, ask, finished, site });
  await checkMobileAction({ p, ask, finished, site });
  await (await import('./aim.mjs')).checkAim({ p, ask, finished, site, calls });
  await checkCorrection({ p, ask, site, calls });
  await checkDisconnect({ p, ask, finished, site, calls });
  await checkHistory({ p, ask, finished, site, calls });
  await checkTravel({ p, ask, finished, site, calls });
  await checkTrace({
    p,
    ask,
    finished,
    site,
    calls,
    base,
    headers,
    owner,
    setSnippet: (s) => (snippet = s),
  });
  await checkSharing({ owner, browser, base });
  assert.equal(writes, 0);
  assert.deepEqual(errors, []);
  console.log('PASS: installation, modes, privacy, budgets, channels and grouped actions');
} finally {
  await browser?.close();
  service.kill();
  site.close();
  provider.close();
  await rm(dev, { recursive: true });
}
