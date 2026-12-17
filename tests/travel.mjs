import assert from 'node:assert/strict';
import { fresh } from './continuity.mjs';

const goal = 'Открой маршрут, забронируй место и впиши Казань';
const city = '<input aria-label="Пункт назначения">';
let bookings = 0;

// An ordinary website with no agent annotations. Count writes on the server.
export function travelPage(req, res, snippet) {
  const [, , kind, page] = new URL(req.url, 'http://fixture').pathname.split('/');
  if (req.method === 'POST') bookings++;
  const form = `<form method="post" action="/travel/${kind}/receipt"><button>Забронировать место</button></form>`;
  const link = `<a href="/travel/${kind}/route">Открыть маршрут</a>`;
  res.setHeader('content-type', 'text/html;charset=utf-8');
  const html = `<!doctype html><body><main>${page === 'receipt' ? city : page === 'route' ? form : link}</main>
    <script>
    const main=document.querySelector('main');
    if (${kind !== 'mpa'}) main.onclick=e=>{
      if(e.target.tagName!=='A')return;
      e.preventDefault();history.pushState(null,'',e.target.href);main.innerHTML=${JSON.stringify(form)};
    };
    if (${kind === 'spa'}) main.onsubmit=async e=>{
      e.preventDefault();const url=e.target.action;await fetch(url,{method:'POST'});
      history.pushState(null,'',url);main.innerHTML=${JSON.stringify(city)};
    };
    </script>${snippet}</body>`;
  if (kind === 'hybrid' && page === 'receipt') setTimeout(() => res.end(html), 900);
  else res.end(html);
}

export function travelSteps(messages) {
  if (messages.findLast((m) => m.role === 'user')?.content !== goal) return;
  const page = messages[0].content;
  if (page.includes('"name":"Пункт назначения"')) {
    if (
      messages.at(-1).role === 'user' ||
      !messages.some((m) => m.tool_calls?.[0]?.function.name === 'browser_type')
    )
      return { name: 'browser_type', args: { id: 1, text: 'Казань' } };
    return;
  }
  return { name: 'browser_click', args: { id: 1 } };
}

export async function checkTravel({ p, ask, finished, site, calls }) {
  const tasks = [];
  const track = (r) => {
    if (r.url().endsWith('/chat/completions')) tasks.push(r.postDataJSON().task);
  };
  p.on('request', track);
  for (const kind of ['mpa', 'spa', 'hybrid']) {
    await p.goto(`${site.origin}/travel/${kind}/start?sa=dev`);
    await fresh(p);
    await p.selectOption('#approve', 'auto');
    const before = bookings,
      n = calls.length;
    tasks.length = 0;
    await ask(goal);
    await p.waitForURL(/\/receipt$/);
    await p.waitForFunction(() => document.querySelector('main input')?.value === 'Казань');
    await finished();
    assert.equal(bookings - before, 1);
    assert.equal(new Set(tasks).size, 1);
    assert.ok(tasks[0]);
    assert.equal(await p.locator('#feed .user').count(), 1);
    assert.equal(await p.inputValue('#approve'), 'auto');
    const receipt = calls
      .slice(n)
      .find((c) => c.messages[0].content.includes('"name":"Пункт назначения"'));
    assert.equal(receipt.messages.at(-1).role, 'tool');
    assert.equal(receipt.messages.at(-1).tool_call_id, receipt.messages.at(-2).tool_calls[0].id);
    if (kind !== 'spa') assert.match(receipt.messages.at(-1).content, /Effects unknown/);
    for (const c of calls.slice(n))
      assert.equal(c.messages.filter((m) => m.role === 'user' && m.content === goal).length, 1);
    const count = calls.length;
    await p.goBack();
    await p.locator('#send:enabled').waitFor();
    assert.equal(calls.length, count);
    assert.equal(bookings - before, 1);
  }
  p.off('request', track);
  const start = `${site.origin}/travel/mpa/start?sa=dev`;
  await p.goto(start);
  await fresh(p);
  await p.selectOption('#approve', 'always');
  await ask(goal);
  await p.click('#yes');
  await p.waitForURL(/\/route$/);
  await p.locator('#question:visible').waitFor();
  assert.match(await p.innerText('#prompt'), /Забронировать место/);
  const count = calls.length,
    before = bookings;
  await p.click('#stop');
  await p.reload();
  await finished();
  assert.equal(calls.length, count);
  assert.equal(bookings, before);

  const config = '**/shop-dev/config';
  await p.route(config, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), steps: 2 } });
  });
  await p.goto(start);
  await fresh(p);
  await p.selectOption('#approve', 'auto');
  await ask(goal);
  await p.waitForURL(/\/receipt$/);
  await finished();
  assert.equal(calls.length - count, 2);
  assert.equal(await p.inputValue('main input'), '');
  assert.match(await p.innerText('#feed'), /лимит шагов/);
  await p.unroute(config);
}
