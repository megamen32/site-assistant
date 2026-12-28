import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { checkTraffic } from './cabinet-traffic.mjs';
const hits = [];
const db = process.env.SITE_ASSISTANT_POSTGRES_TEST_URL;
assert.ok(db);
assert.equal(new URL(db).port, process.env.PGPORT);
const sql = (statement) =>
  execFileSync('psql', ['-X', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', statement]);
const token = crypto.randomUUID(),
  key = crypto.randomUUID();
const sites = [];
let creates = 0,
  down = false,
  empty = false;
const api = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, `Bearer ${key}`);
  if (down) return res.writeHead(503).end();
  const { pathname, searchParams: q } = new URL(req.url, 'http://localhost');
  const send = (x) => res.end(JSON.stringify(x));
  if (pathname === '/api/organizations/test/sites') {
    if (req.method === 'GET') return send({ sites });
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.equal(JSON.parse(body).domain, 'demo.invalid');
    creates++;
    sites.push({
      domain: 'demo.invalid',
      siteId: 32,
      id: 'abcdef012345',
      organizationId: 'test',
      type: null,
    });
    return send(sites[0]);
  }
  if (pathname.startsWith('/api/sites/33/')) {
    assert.equal(q.get('time_zone'), 'UTC');
    assert.deepEqual(JSON.parse(q.get('filters'))[0].value, ['shop.invalid']);
    if (pathname.endsWith('/overview'))
      return send({ data: { users: hits.length, pageviews: hits.length } });
    return send({
      data: {
        data: hits.map((hit) => ({
          value: q.get('parameter') === 'pathname' ? hit.pathname : new URL(hit.referrer).hostname,
          count: 1,
          pageviews: 1,
        })),
      },
    });
  }
  if (empty && q.get('time_zone') === 'UTC') {
    assert.ok(q.get('start_date') <= q.get('end_date'));
  } else {
    assert.equal(q.get('time_zone'), 'Europe/Moscow');
    assert.equal(q.get('start_date'), '2026-12-27');
  }
  assert.deepEqual(JSON.parse(q.get('filters')), [
    { parameter: 'hostname', type: 'equals', value: ['demo.invalid'] },
  ]);
  if (pathname === '/api/sites/32/overview')
    return send({ data: { users: empty ? 0 : 1, pageviews: empty ? 0 : 2 } });
  assert.equal(pathname, '/api/sites/32/metric');
  send({
    data: {
      data: empty
        ? []
        : [
            {
              value: q.get('parameter') === 'pathname' ? '/help' : 'example.org',
              count: 1,
              pageviews: 2,
            },
          ],
    },
  });
}).listen(0, '127.0.0.1');
await once(api, 'listening');
const service = spawn('target/debug/site-assistant', [], {
  env: {
    PATH: process.env.PATH,
    LISTEN: '127.0.0.1:0',
    DATABASE_URL: db,
    SITE_ORIGIN: 'https://demo.invalid',
    ADMIN_TOKEN: token,
    RYBBIT_URL: `http://127.0.0.1:${api.address().port}`,
    RYBBIT_ORG: 'test',
    RYBBIT_KEY: key,
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
try {
  const base =
    'http://' +
    (await once(service.stdout, 'data'))[0].toString().trim().split(' ').at(-1) +
    '/admin/projects';
  const owner = { authorization: `Bearer ${token}` };
  const path = '/demo/traffic';
  const report = path + '?from=2026-12-27&to=2026-12-28&timezone=Europe%2FMoscow';
  const call = async (url, method = 'GET', headers = owner, status = 200) => {
    const res = await fetch(base + url, { method, headers });
    assert.equal(res.status, status, url);
    if (status === 200) return res.json();
  };
  assert.equal((await call(report)).status, 'disabled');
  await call(report.replace('2026-12-27', '2026-12-29'), 'GET', owner, 400);
  await call(report.replace('Europe%2FMoscow', 'Bad%2FZone'), 'GET', owner, 400);
  await Promise.all([call(path, 'POST'), call(path, 'POST')]);
  assert.deepEqual(await call(path, 'POST'), { status: 'enabled', rybbit: 'abcdef012345' });
  assert.equal(creates, 1);
  const result = await call(report);
  console.log(result);
  assert.equal(result.views, 2);
  assert.equal(result.pages[0].value, '/help');
  assert.equal(result.dashboard, `http://127.0.0.1:${api.address().port}/32/main`);
  assert.ok(!JSON.stringify(result).includes(key));
  const settings = (await call('')).projects.demo;
  const forged = await fetch(base + '/demo', {
    method: 'POST',
    headers: { ...owner, 'content-type': 'application/json' },
    body: JSON.stringify({ ...settings, rybbit: 'aaaaaaaaaaaa' }),
  });
  assert.equal(forged.status, 403);
  sql("DELETE FROM traffic_sites WHERE project='demo'");
  assert.equal((await call(report)).status, 'unlinked');
  assert.equal((await call(path, 'POST')).status, 'enabled');
  assert.equal(creates, 1);
  sql(
    `INSERT INTO viewers(project,expires) VALUES ('demo',9999999999); INSERT INTO viewer_sessions(digest,expires,viewer) SELECT sha256('guest'::bytea),9999999999,id FROM viewers; INSERT INTO projects SELECT 'other',settings FROM projects WHERE id='demo'`,
  );
  const guest = { cookie: 'sa_session=guest', 'x-site-assistant': 'admin' };
  const view = await call(report, 'GET', guest);
  assert.equal(view.views, 2);
  assert.ok(!view.dashboard);
  await call(path, 'POST', guest, 403);
  await call(report.replace('demo', 'other'), 'GET', guest, 403);
  await call(report.replace('demo', 'other'), 'GET', owner, 403);
  await call(report + '&siteId=42', 'GET', owner, 400);
  sites[0].domain = 'other.invalid';
  await call(report, 'GET', owner, 403);
  await call(path, 'POST', owner, 403);
  sites[0].domain = 'demo.invalid';
  empty = true;
  assert.equal((await call(report)).status, 'empty');
  down = true;
  assert.equal((await call(report)).status, 'unavailable');
  assert.ok((await call('')).projects.demo);
  await call('/demo');
  down = false;
  sites.push({ ...sites[0], domain: 'shop.invalid', siteId: 33, id: 'abcdef012346' });
  sql("INSERT INTO owner_sessions VALUES(sha256('owner'::bytea),9999999999)");
  await checkTraffic(new URL(base).origin, hits, sql);
} finally {
  service.kill();
  api.close();
}
