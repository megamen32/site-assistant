import assert from 'node:assert/strict';
import { fresh } from './continuity.mjs';

const goal = 'Растяни историю';
const label = 'Поле '.padEnd(90, 'а');

// An ordinary page with many fields: every observation returns a long control list.
export function tracePage(req, res, snippet) {
  res.setHeader('content-type', 'text/html;charset=utf-8');
  const fields = Array.from({ length: 60 }, (_, i) => `<input aria-label="${label}${i + 1}">`).join(
    '',
  );
  res.end(`<!doctype html><body><main><canvas width="80" height="80"></canvas><form method="post">
    ${fields}<button>Сохранить заметку</button></form></main>${snippet}</body>`);
}

// Returns 'READY' once the summary opens a fresh context.
export function traceSteps(messages) {
  if (messages.findLast((m) => m.role === 'user')?.content !== goal) return;
  if (
    messages.some((m) => typeof m.content === 'string' && m.content.startsWith('Сводка прежнего'))
  )
    return 'READY';
  return { name: 'browser_snapshot', args: {} };
}

const transcript = async (base, headers, path = '') =>
  (await fetch(`${base}/admin/transcripts/shop-dev${path}`, { headers })).json();

export async function checkTrace({
  p,
  ask,
  finished,
  site,
  calls,
  base,
  headers,
  setSnippet,
  owner,
}) {
  await p.goto(site.origin + '/trace/page?sa=dev');
  await fresh(p);
  await p.click('#full');
  let summaries = 0;
  const track = (r) => {
    if (!r.url().endsWith('/chat/completions')) return;
    const body = r.postDataJSON();
    if (!body.tools?.length) summaries++;
  };
  p.on('request', track);
  const logs = [];
  p.on('console', (m) => logs.push(m.text().slice(0, 90)));
  await ask(goal);
  await finished();
  assert.equal(
    summaries,
    1,
    `${await p.innerText('#status')} | ${(await p.innerText('#feed')).slice(-220)} | ${logs.join(' § ')}`,
  );
  assert.match(await p.innerText('#feed'), /Суммаризация/);
  const compact = calls.findLast((c) =>
    c.messages.some(
      (m) => typeof m.content === 'string' && m.content.startsWith('Сводка прежнего'),
    ),
  );
  assert.ok(compact, 'Сжатая история уходит модели');
  const summary = compact.messages.find(
    (m) => typeof m.content === 'string' && m.content.startsWith('Сводка прежнего'),
  );
  assert.ok(summary.content.length < 4000, 'История после сводки компактна');
  p.off('request', track);

  const list = await transcript(base, headers);
  assert.ok(Array.isArray(list) && list.length >= 5, JSON.stringify(list).slice(0, 160));
  const details = [];
  for (const row of list.slice(0, 8)) details.push(await transcript(base, headers, `/${row.id}`));
  assert.ok(
    details.some((d) => JSON.stringify(d).includes('Сводка прежнего')),
    'Сводка попала в транскрипт',
  );
  const detail = details.find((d) => d.request.messages.some((m) => m.role === 'tool'));
  assert.ok(detail, 'Есть вызов с результатом инструмента');
  const longest = Math.max(
    ...detail.request.messages.map((m) => String(JSON.stringify(m.content) ?? '').length),
  );
  assert.ok(longest <= 2100, `Длинные строки обрезаны: ${longest}`);
  assert.equal(
    (
      await fetch(`${base}/admin/transcripts/shop-dev`, {
        headers: { 'X-Site-Assistant': 'admin' },
      })
    ).status,
    403,
    'Транскрипты видит только владелец',
  );

  await ask('Цвет рисунка?');
  await finished();
  const rows = await transcript(base, headers);
  const vision = [];
  for (const row of rows.slice(0, 6)) vision.push(await transcript(base, headers, `/${row.id}`));
  const imagePart = JSON.stringify(vision).match(/.{0,80}image.{0,120}/i);
  assert.ok(
    vision.some((d) => JSON.stringify(d).includes('[image')),
    `Картинка хранится ссылкой-размером: ${imagePart?.[0] ?? 'нет image'} ${JSON.stringify(
      vision.map((d) => d.request.messages.map((m) => m.role).join(',')),
    ).slice(0, 200)}`,
  );
  assert.ok(!vision.some((d) => JSON.stringify(d).includes('data:image')), 'Пиксели не хранятся');

  setSnippet(`<script src="${base}/widget.js" data-project="quiet"></script>`);
  await fetch(`${base}/admin/projects/quiet`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      origin: site.origin,
      name: 'quiet',
      model: 'local/test',
      instructions: '',
      enabled: true,
      analytics: false,
      monthly: 1000000,
      per_task: 24000,
      steps: 12,
      confirm: true,
      transcripts: false,
    }),
  });
  await p.goto(site.origin + '/trace/page');
  await fresh(p);
  await p.click('#full');
  await ask(goal);
  await finished();
  assert.deepEqual(
    await (await fetch(`${base}/admin/transcripts/quiet`, { headers })).json(),
    [],
    'Записей нет',
  );

  // The owner sees the same transcript in the cabinet.
  await owner.goto(`${base}/admin`);
  await owner.selectOption('#project', 'shop-dev');
  const first = owner.locator('#trace-list details').first();
  await first.waitFor();
  await first.locator('summary').click();
  await owner.locator('#trace-list details pre').first().waitFor();
  const text = await owner.locator('#trace-list details pre').first().innerText();
  assert.ok(text.length > 40, 'Транскрипт виден владельцу в кабинете');
  setSnippet(
    `<script src="${base}/widget.js" data-project="shop" data-dev-project="shop-dev"></script>`,
  );
}
