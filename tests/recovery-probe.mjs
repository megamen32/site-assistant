// Research only: kill our own local binary after the stub provider observes a call.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const dir = await mkdtemp(join(tmpdir(), 'sa-probe-'));
const token = crypto.randomUUID();
const seen = [];
let fixture;
const provider = createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.setHeader('content-type', 'text/html');
    return res.end(fixture);
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { request } = JSON.parse(JSON.parse(raw).messages[1].content);
  seen.push(request);
  provider.emit('observed');
  if (request === 'race' || seen.length === 1) return;
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      choices: [{ message: { content: '{"message":"ok"}' } }],
      usage: { prompt_tokens: 120, completion_tokens: 10 },
    }),
  );
}).listen(0, '127.0.0.1');
await once(provider, 'listening');
const origin = `http://127.0.0.1:${provider.address().port}`;
const start = async () => {
  const proc = spawn(process.env.BIN || 'target/debug/site-assistant', [], {
    env: {
      LISTEN: '127.0.0.1:0',
      SITE_ORIGIN: origin,
      DATABASE_URL: process.env.SITE_ASSISTANT_POSTGRES_TEST_URL,
      ADMIN_TOKEN: token,
      PROVIDERS: JSON.stringify([
        { model: 'fixture', url: `http://127.0.0.1:${provider.address().port}` },
      ]),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(proc.stdout, 'data', { signal: AbortSignal.timeout(8000) }).catch(
    (error) => {
      proc.kill('SIGKILL');
      throw error;
    },
  );
  const url = `http://${chunk.toString().trim().split(' ').at(-1)}`;
  const send = (path, data) =>
    fetch(url + path, {
      method: data ? 'POST' : 'GET',
      headers: path.startsWith('/admin/')
        ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
        : { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(12000),
    });
  const ask = (id, operation, goal, task = 'a') =>
    send(`/v1/${id}/plan`, { task, operation, mode: 'do', goal, nodes: [] });
  const stats = async (id) => (await (await send(`/admin/projects/${id}`)).json()).usage;
  const kill = async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const closed = once(proc, 'exit');
    proc.kill('SIGKILL');
    await closed;
  };
  return { url, send, ask, stats, kill };
};

let server;
try {
  server = await start();
  const received = once(provider, 'observed', { signal: AbortSignal.timeout(6000) });
  const lost = server.ask('demo', 'first', 'hold').catch(() => null);
  await received;
  const [held] = await server.stats('demo');
  assert.equal(held.pending, 1);
  await server.kill();
  assert.equal(await lost, null);
  server = await start();
  assert.deepEqual(await server.stats('demo'), [held]);
  const retry = await server.ask('demo', 'first', 'hold');
  assert.equal(retry.status, 409);
  assert.equal(seen.length, 1);
  const fresh = await server.ask('demo', 'different', 'hold');
  const [after] = await server.stats('demo');
  console.log({
    retry: retry.status,
    fresh: fresh.status,
    providerCalls: seen.length,
    pending: after.pending,
    reserved: held.budget_used,
  });
  const { demo } = (await (await server.send('/admin/projects')).json()).projects;
  const limit = held.budget_used;
  assert.ok(
    (await server.send('/admin/projects/race', { ...demo, monthly: limit, per_task: limit })).ok,
  );
  const before = seen.length;
  const observed = once(provider, 'observed', { signal: AbortSignal.timeout(6000) });
  const requests = ['first', 'second'].map((op) =>
    server.ask('race', op, 'race', op).then(
      (r) => r.status,
      () => 0,
    ),
  );
  assert.equal(await Promise.race(requests), 429);
  await observed;
  assert.equal((await server.stats('race'))[0].pending, 1);
  await server.kill();
  await Promise.all(requests);
  assert.equal(seen.length - before, 1);
  console.log('two contenders for one reservation: one provider request, one 429');
  server = await start();
  const event = {
    id: 'a',
    visit: 'v',
    task: 't',
    screen: 's',
    target: 'x',
    author: 'human',
    kind: 'click',
  };
  let conflict;
  for (const [id, target] of [
    ['demo', 'x'],
    ['demo', 'x'],
    ['demo', 'y'],
    ['race', 'y'],
  ]) {
    const response = await server.send(`/v1/${id}/events`, [{ ...event, target }]);
    if (id === 'demo' && target === 'y') conflict = response.status;
    else assert.ok(response.ok);
  }
  for (const [id, target] of [
    ['demo', 'x'],
    ['race', 'y'],
  ]) {
    const { events } = await (await server.send(`/admin/projects/${id}`)).json();
    assert.deepEqual(
      events.map((e) => [e.target, e.count]),
      [[target, 1]],
    );
  }
  const batches = await browserProbe(server.url);
  const { events } = await (await server.send('/admin/projects/demo')).json();
  const counts = Object.fromEntries(events.map((e) => [e.target, e.count]));
  console.log({ conflict, batches, counts });
  if (process.argv.includes('--require-conflict')) assert.equal(conflict, 409);
  if (process.argv.includes('--require-delivery')) assert.deepEqual([counts.A, counts.B], [1, 1]);
  if (process.argv.includes('--require-fence')) {
    assert.equal(before, 1);
    assert.equal(fresh.status, 409);
    assert.equal(after.pending, 1);
  }
} finally {
  await server?.kill();
  provider.closeAllConnections();
  provider.close();
  await rm(dir, { recursive: true, force: true });
}

async function browserProbe(url) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
  });
  try {
    const page = await browser.newPage();
    const batches = [];
    fixture = `<button data-sa-id="A">A</button><button data-sa-id="B">B</button><script src="${url}/v1.js" data-project="demo"></script>`;
    await page.route(`${url}/v1/demo/events`, (r) => {
      batches.push(
        r
          .request()
          .postDataJSON()
          .map((e) => e.target),
      );
      return batches.length === 1 ? r.abort() : r.continue();
    });
    await page.goto(origin);
    await page.locator('#launcher').waitFor({ timeout: 5000 });
    const failed = page.waitForEvent('requestfailed', {
      predicate: (r) => r.url().endsWith('/events'),
      timeout: 5000,
    });
    await page.getByText('A', { exact: true }).click();
    await failed;
    const delivered = (target) =>
      page.waitForResponse(
        (r) =>
          r.url().endsWith('/events') &&
          r.status() === 200 &&
          r
            .request()
            .postDataJSON()
            .some((e) => e.target === target),
        { timeout: 9500 },
      );
    const sent = delivered('B');
    const retried = process.argv.includes('--require-delivery')
      ? delivered('A').catch((error) => {
          if (error.name !== 'TimeoutError') throw error;
        })
      : undefined;
    await page.getByText('B', { exact: true }).click();
    await Promise.all([sent, retried]);
    return batches;
  } finally {
    await browser.close();
  }
}
